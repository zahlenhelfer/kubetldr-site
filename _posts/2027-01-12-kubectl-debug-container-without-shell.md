---
layout: post
title: "kubectl debug: get into a container that has no shell"
date: 2027-01-12 09:00:00 +0100
categories: [kubernetes]
tags: [kubernetes, kubectl, debugging, distroless, security, devsecops, k3s, cka]
description: "kubectl exec fails because the image has no shell, and that is on purpose. The problem, the fix with kubectl debug, and why /proc/1/root sometimes says Permission denied."
published: true
episode: "EP 02"
command: "kubectl debug"
# youtube_id: ""  # TODO: add the short ID once it is live
---

> **Companion post to the kube tl;dr short "EP02 — kubectl debug: no hatch for attackers, a docking port for you".**
> The short gives you the 60-second version. This post adds the context — and a k3s lab to try it.

## TL;DR

- `kubectl exec … -- sh` starts a program **from the image**. No shell in the image, nothing to start. That is a security feature, not a bug.
- Fix: `kubectl debug -it … --target=…`. It adds a temporary container with your tools to the running pod. No restart, and the image stays untouched.
- The app's files are under `/proc/1/root`. `Permission denied` there? The debug **profile** decides, and its default changed in kubectl 1.36.
- The app keeps crashing? `--copy-to` debugs a copy of the pod instead.
- Ephemeral containers stay in the pod spec until the pod is deleted.

---

## The problem

The app misbehaves, and you want to look inside:

```console
$ kubectl get pod web
NAME   READY   STATUS    RESTARTS   AGE
web    1/1     Running   0          2s

$ kubectl exec -it web -- sh
error: Internal error occurred: …
exec: "sh": executable file not found in $PATH
```

(Real output, kubectl v1.37.4 against Kubernetes v1.37.0. The error is shortened, the last part is the one that counts.) The pod is `Running`, but there is no way in.

## Why: exec only runs what is in the image

`kubectl exec` brings nothing along. It starts a program that already exists in the container, and this image has no `sh`. It is **distroless**: the application and its runtime dependencies, but no package manager and no shell ([Distroless](https://github.com/GoogleContainerTools/distroless)).

That is on purpose. Someone who breaks into the app finds almost nothing to work with. The price is that you don't either, and the Kubernetes docs name exactly this case as a reason for ephemeral containers ([Ephemeral Containers](https://kubernetes.io/docs/concepts/workloads/pods/ephemeral-containers/)).

Adding a shell to the image "just for debugging" is not a fix: it is there for the attacker, too.

## The fix: bring your own container

```console
$ kubectl debug -it web --image=busybox:1.37 --target=app --profile=general
/ # ps -o pid,user,args
PID   USER     COMMAND
    1 65532    /server
…
/ # ls /proc/1/root/
bin     dev     home    lib64   root    sbin    sys     usr
boot    etc     lib     proc    run     server  tmp     var
```

`kubectl debug` adds an ephemeral container to the running pod ([Debug Running Pods](https://kubernetes.io/docs/tasks/debug/debug-application/debug-running-pod/)). Each flag has one job:

| Flag | What it does |
|---|---|
| `--image` | your toolbox, any image you like |
| `--target` | shares the processes of the container `app` |
| `--profile` | sets the rights of the debug container |

`ls /` would show the files of busybox. `/proc/1/root` is the root directory as process 1 sees it, and process 1 is the app. There is its binary, `server`. The pod still says `RESTARTS 0`.

Three details for production:

- **Pod Security applies here, too.** The `general` profile adds the capability `SYS_PTRACE`, and a namespace that enforces `baseline` rejects that ([Pod Security Standards](https://kubernetes.io/docs/concepts/security/pod-security-standards/)). `--profile=baseline` gets in, but only shows you the processes.
- **Treat it like `exec` in RBAC.** kubectl needs `patch` on `pods/ephemeralcontainers`, plus `create` on `pods/attach` for `-it`. Whoever has that can run any image inside your pods.
- **The container stays in the spec.** You can't change or remove an ephemeral container once it is added ([same page](https://kubernetes.io/docs/concepts/workloads/pods/ephemeral-containers/)). After the incident, replace the pod with a fresh one.

## Permission denied, although you are root

The same `ls`, another laptop:

```console
/ # id -u
0
/ # ls /proc/1/root/
ls: /proc/1/root/: Permission denied
```

The kernel guards this path with the same check as `ptrace` ([proc_pid_root(5)](https://man7.org/linux/man-pages/man5/proc_pid_root.5.html)). Being root in your own container is not enough. You need `SYS_PTRACE`, or you have to be **the same user** as the app ([ptrace(2)](https://man7.org/linux/man-pages/man2/ptrace.2.html)). So the profile decides:

| Profile | Runs as | App's files |
|---|---|---|
| `general` | root, plus `SYS_PTRACE` | readable |
| `baseline` | root | denied |
| `legacy` | root | denied |
| `restricted` `--custom` | 65532, like the app | readable |

The default is `general` since kubectl 1.36. Before that it was `legacy` ([source of v1.35](https://github.com/kubernetes/kubectl/blob/v0.35.0/pkg/cmd/debug/debug.go), [source of v1.36](https://github.com/kubernetes/kubectl/blob/v0.36.0/pkg/cmd/debug/debug.go)), which is why the same command behaves differently on two laptops. In runbooks, always write the profile down.

The last row is the one for production: no root, no extra capability. `--custom` merges a partial container spec into the profile:

```yaml
# debug-as-app.yaml
securityContext:
  runAsUser: 65532    # the app's user, "nonroot" in distroless images
  runAsGroup: 65532
```

```bash
kubectl debug -it web --image=busybox:1.37 --target=app \
  --profile=restricted --custom=debug-as-app.yaml
```

Don't forget the file: `restricted` demands a non-root user, busybox runs as root, and the container never starts (`CreateContainerConfigError`).

## The app keeps crashing: debug a copy

`--target` needs a running container to dock to. If the app crashes before you can look around, let kubectl create a second pod from the same spec, with your container in it:

```console
$ kubectl debug web --image=busybox:1.37 --copy-to=web-debug \
    --share-processes --profile=general -- sleep 3600
Defaulting debug container name to debugger-8vxtb.

$ kubectl get pods --show-labels
NAME        READY   STATUS    RESTARTS   AGE   LABELS
web         1/1     Running   0          9s    app=web
web-debug   2/2     Running   0          0s    <none>

$ kubectl exec -it web-debug -c debugger-8vxtb -- sh
```

`web` is untouched, and `web-debug` runs two containers: the app and yours. If the app crashes again, your container keeps running. Three things to know:

- **No traffic.** With the `general` profile the copy has no labels, so no Service selects it.
- **The app is not PID 1 here.** `--share-processes` gives the whole pod one process namespace, and PID 1 is the pause container ([Share Process Namespace](https://kubernetes.io/docs/tasks/configure-pod-container/share-process-namespace/)). Look up the PID with `ps`, then use `/proc/<pid>/root`.
- **It is a real pod.** Nothing cleans it up for you: `kubectl delete pod web-debug`.

## The CKA habit

Troubleshooting is 30 % of the CKA, the largest domain ([CKA exam page](https://training.linuxfoundation.org/certification/certified-kubernetes-administrator-cka/)). The habit: when `kubectl exec` says `executable file not found`, don't rebuild the image. Read the logs first, then run `kubectl debug` with `--target`. The examples are in `kubectl debug --help`.

## Try it yourself (k3s)

The lab scripts are in [kubetldr-labs/ep02-kubectl-debug](https://github.com/zahlenhelfer/kubetldr-labs/tree/main/ep02-kubectl-debug). You need a Linux machine or VM, `sudo`, Docker to build the small demo app, and **kubectl installed before k3s** ([Install kubectl on Linux](https://kubernetes.io/docs/tasks/tools/install-kubectl-linux/)).

```bash
git clone https://github.com/zahlenhelfer/kubetldr-labs.git
cd kubetldr-labs/ep02-kubectl-debug
./k3s-lab.sh        # k3s + the lab: exec fails, all profiles, Pod Security, --copy-to
./k3s-cleanup.sh    # remove k3s
```

Every step checks its result and stops if something differs from this post. The script uses the k3s admin kubeconfig as root: fine on a lab VM, never something to copy around ([K3s Cluster Access](https://docs.k3s.io/cluster-access)). Prefer kind? Run `./lab.sh` instead.

<!-- Verified: all seven lab steps on kind (v1.37.0, v1.38.0) and k3s v1.37.0+k3s1 in a container, 2026-12-29. TODO before publishing: run k3s-lab.sh on a fresh VM. -->

## Sources

- [Debug Running Pods](https://kubernetes.io/docs/tasks/debug/debug-application/debug-running-pod/) — `kubectl debug`, `--target`, `--copy-to`, profiles and custom profiles
- [Ephemeral Containers](https://kubernetes.io/docs/concepts/workloads/pods/ephemeral-containers/) — what they are, distroless as a use case, no change or removal
- [kubectl debug reference](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_debug/) — all flags, the default profile
- [Share Process Namespace between Containers in a Pod](https://kubernetes.io/docs/tasks/configure-pod-container/share-process-namespace/) — what PID 1 is with `--share-processes`
- [Pod Security Standards](https://kubernetes.io/docs/concepts/security/pod-security-standards/) — allowed capabilities, checks on `spec.ephemeralContainers`
- [Distroless container images](https://github.com/GoogleContainerTools/distroless) — what is in them and what isn't
- [proc_pid_root(5)](https://man7.org/linux/man-pages/man5/proc_pid_root.5.html), [ptrace(2)](https://man7.org/linux/man-pages/man2/ptrace.2.html) — who may look into `/proc/<pid>/root`
- [Securing Production Debugging in Kubernetes](https://kubernetes.io/blog/2026/03/18/securing-production-debugging-in-kubernetes/) — further reading: RBAC for on-call access
- [Certified Kubernetes Administrator (CKA)](https://training.linuxfoundation.org/certification/certified-kubernetes-administrator-cka/) — domains and weights
- [Install and Set Up kubectl on Linux](https://kubernetes.io/docs/tasks/tools/install-kubectl-linux/), [K3s Cluster Access](https://docs.k3s.io/cluster-access) — lab setup and the admin kubeconfig
