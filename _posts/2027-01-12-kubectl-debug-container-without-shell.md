---
layout: post
title: "kubectl debug: get into a container that has no shell"
date: 2027-01-12 09:00:00 +0100
categories: [kubernetes]
tags: [kubernetes, kubectl, debugging, distroless, security, devsecops, k3s, cka]
description: "kubectl exec fails because the image has no shell. How kubectl debug brings your own tools, why /proc/1/root sometimes says Permission denied, and what Pod Security thinks about it."
published: true
episode: "EP 02"
command: "kubectl debug"
# youtube_id: ""  # TODO: add the short ID once it is live
---

> **Companion post to the kube tl;dr short "EP02 — kubectl debug: no hatch for attackers, a docking port for you".**
> The short gives you the 60-second version. This post adds the context — and a k3s lab to try it.

## TL;DR

- No shell in the image is a **security feature**, not a bug. `kubectl exec … -- sh` has nothing to start.
- `kubectl debug` adds an **ephemeral container** with your tools to the running pod. No restart, no new image.
- `--target` shares the app's processes, and `/proc/1/root` shows its files. `Permission denied` there? Your debug **profile** decides.
- App keeps crashing? `--copy-to` debugs a copy instead.
- Ephemeral containers stay in the pod spec until the pod is deleted.

---

## The problem

```console
$ kubectl exec -it web -- sh
error: Internal error occurred: …
exec: "sh": executable file not found in $PATH
```

(Shortened. All outputs in this post are real: kubectl v1.37.4 against Kubernetes v1.37.0.) The pod is fine. Its image is distroless: only the application and its runtime dependencies, no package manager and no shell ([Distroless](https://github.com/GoogleContainerTools/distroless)). An attacker who gets into the app finds almost nothing to work with. Neither do you.

Adding a shell to the image "just for debugging" gives it to both of you. So bring the tools only when you need them.

## The fix: bring your own container

```bash
kubectl debug -it web --image=busybox:1.37 --target=app
```

This adds an ephemeral container to the running pod and attaches your terminal to it ([Debug Running Pods](https://kubernetes.io/docs/tasks/debug/debug-application/debug-running-pod/)). `--image` is your toolbox. `--target` puts it into the process namespace of the container `app`, so you see what runs there:

```console
/ # ps -o pid,user,args
PID   USER     COMMAND
    1 65532    /server
…

$ kubectl get pod web
NAME   READY   STATUS    RESTARTS   AGE
web    1/1     Running   0          2s
```

`RESTARTS 0`: the app didn't notice.

## The app's files are in /proc/1/root

`ls /` shows the files of *your* container, busybox. The app's files are one link away: `/proc/<pid>/root` points to the root directory as that process sees it, and the app is PID 1.

```console
/ # ls /proc/1/root/
bin     dev     home    lib64   root    sbin    sys     usr
boot    etc     lib     proc    run     server  tmp     var
```

There is `server`, the app's binary. Or you get this, as root:

```console
/ # ls /proc/1/root/
ls: /proc/1/root/: Permission denied
```

The kernel guards this link with the same check as `ptrace` ([proc_pid_root(5)](https://man7.org/linux/man-pages/man5/proc_pid_root.5.html)). Being root in your container is not enough. You need the capability `SYS_PTRACE`, or you have to be **the same user** as the app ([ptrace(2)](https://man7.org/linux/man-pages/man2/ptrace.2.html)).

### Your profile decides

`--profile` sets the security context of the debug container. The same `ls`, four ways:

| Profile | Runs as | App's files |
|---|---|---|
| `general` | root, plus `SYS_PTRACE` | readable |
| `baseline` | root | denied |
| `legacy` | root | denied |
| `restricted` `--custom` | 65532, like the app | readable |

The default is `general` since kubectl 1.36. Before that it was `legacy`, so the same command can work on your laptop and fail on your colleague's ([kubectl source, v1.35](https://github.com/kubernetes/kubectl/blob/v0.35.0/pkg/cmd/debug/debug.go) and [v1.36](https://github.com/kubernetes/kubectl/blob/v0.36.0/pkg/cmd/debug/debug.go)). `legacy` is on its way out:

```console
--profile=legacy is deprecated and planned to be removed in v1.39. It is recommended to specify other profile, for example "--profile=general".
```

In runbooks, always write the profile down.

### The least-privilege way

The last row of the table is the one I'd use in production: no root, no extra capability. `--custom` merges a partial container spec into the profile:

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

`restricted` alone is not enough here: it demands a non-root user, but busybox runs as root by default. The container then never starts (`CreateContainerConfigError`).

## Is this a backdoor?

No. A shell in the image is there for everyone who gets into the container, and nobody has to ask. `kubectl debug` goes through the API server, with three controls you already have:

**Pod Security** checks ephemeral containers like any other container ([Pod Security Standards](https://kubernetes.io/docs/concepts/security/pod-security-standards/)). In a namespace that enforces `baseline`, the default profile is rejected:

```console
$ kubectl debug web --image=busybox:1.37 --target=app --profile=general
Error from server (Forbidden): pods "web" is forbidden: violates PodSecurity "baseline:latest": non-default capabilities (container "dbg-general" must not include "SYS_PTRACE" in securityContext.capabilities.add)
```

**RBAC** decides who may do it. kubectl needs `patch` on `pods/ephemeralcontainers`, plus `create` on `pods/attach` for `-it`. Treat it like `pods/exec`: whoever has it can run any image inside your pods.

```bash
kubectl auth can-i patch pods --subresource=ephemeralcontainers
```

**The pod keeps the evidence.** You can't change or remove an ephemeral container once it is added ([Ephemeral Containers](https://kubernetes.io/docs/concepts/workloads/pods/ephemeral-containers/)):

```console
$ kubectl get pod web -o jsonpath='{.spec.ephemeralContainers[*].name}'
dbg-general dbg-baseline dbg-as-app
```

After an incident, replace the pod with a fresh one.

## The app keeps crashing? Use a copy

A crashing container is a bad place to look around. `--copy-to` creates a second pod from the same spec and adds your container to that one:

```console
$ kubectl debug web --image=busybox:1.37 --copy-to=web-debug --share-processes --profile=general -- sleep 3600
Defaulting debug container name to debugger-8vxtb.

$ kubectl get pods --show-labels
NAME        READY   STATUS    RESTARTS   AGE   LABELS
web         1/1     Running   0          9s    app=web
web-debug   2/2     Running   0          0s    <none>
```

The copy has no labels, so no Service sends traffic to it. Delete it when you're done.

## Which one do I need?

Start with `kubectl debug -it POD --image=busybox:1.37` and add (rows 2 to 4 together with `--target`):

| Situation | Add |
|---|---|
| See the app's processes | `--target=CONTAINER` |
| Read the app's files | `--profile=general` |
| … without root | `--profile=restricted` `--custom=debug-as-app.yaml` |
| The namespace enforces `baseline` | `--profile=baseline` (processes, but not another user's files) |
| The app crashes on start | `--copy-to=POD-debug --share-processes` instead of `--target` |

## The CKA habit

Troubleshooting is 30 % of the CKA, the largest domain ([CKA exam page](https://training.linuxfoundation.org/certification/certified-kubernetes-administrator-cka/)). The habit: when `kubectl exec` says `executable file not found`, don't rebuild the image. Read the logs first, then run `kubectl debug` with `--target`. You don't have to remember the flags, the examples are in `kubectl debug --help`.

## Try it yourself (k3s)

The lab scripts are in [kubetldr-labs/ep02-kubectl-debug](https://github.com/zahlenhelfer/kubetldr-labs/tree/main/ep02-kubectl-debug). You need a Linux machine or VM, `sudo`, Docker to build the small demo app, and **kubectl installed before k3s** ([Install kubectl on Linux](https://kubernetes.io/docs/tasks/tools/install-kubectl-linux/)).

```bash
git clone https://github.com/zahlenhelfer/kubetldr-labs.git
cd kubetldr-labs/ep02-kubectl-debug
./k3s-lab.sh        # k3s + the lab: exec fails, all profiles, Pod Security, --copy-to
./k3s-cleanup.sh    # remove k3s
```

Every step checks its result and stops if something differs from this post. The script uses the k3s admin kubeconfig as root: fine on a lab VM, never something to copy around ([K3s Cluster Access](https://docs.k3s.io/cluster-access)). Prefer kind? Run `./lab.sh` instead.

## Sources

- [Debug Running Pods](https://kubernetes.io/docs/tasks/debug/debug-application/debug-running-pod/) — `kubectl debug`, `--target`, `--copy-to`, profiles and custom profiles
- [Ephemeral Containers](https://kubernetes.io/docs/concepts/workloads/pods/ephemeral-containers/) — what they are, distroless as a use case, no change or removal
- [kubectl debug reference](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_debug/) — all flags, the default profile
- [Pod Security Standards](https://kubernetes.io/docs/concepts/security/pod-security-standards/) — allowed capabilities, checks on `spec.ephemeralContainers`
- [Distroless container images](https://github.com/GoogleContainerTools/distroless) — what is in them and what isn't
- [proc_pid_root(5)](https://man7.org/linux/man-pages/man5/proc_pid_root.5.html), [ptrace(2)](https://man7.org/linux/man-pages/man2/ptrace.2.html) — who may look into `/proc/<pid>/root`
- [Securing Production Debugging in Kubernetes](https://kubernetes.io/blog/2026/03/18/securing-production-debugging-in-kubernetes/) — RBAC for on-call access
- [Certified Kubernetes Administrator (CKA)](https://training.linuxfoundation.org/certification/certified-kubernetes-administrator-cka/) — domains and weights
