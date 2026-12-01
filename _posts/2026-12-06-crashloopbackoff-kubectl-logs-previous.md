---
layout: post
title: "CrashLoopBackOff and logs that look healthy: kubectl logs --previous"
date: 2026-12-06 09:00:00 +0100
categories: [kubernetes]
tags: [kubernetes, kubectl, crashloopbackoff, logging, troubleshooting, k3s, cka]
description: "Why kubectl logs shows a healthy start while the pod keeps crashing, what --previous really reads, how to read Last State, and why your fix deletes the crash evidence."
published: true
episode: "XMAS26 2/5"
# youtube_id: ""  # TODO: add the short ID once it is live
---

> **Companion post to the kube tl;dr short "XMAS26 2/5 — The reindeer that won't stop restarting".**
> The short gives you the 60-second version. This post adds the context — and a k3s lab to try it.

## TL;DR

- Every restart creates a **new container instance**. `kubectl logs` shows the current one — often just the healthy-looking start.
- `kubectl logs --previous` (`-p`) shows the instance **before** it — the one that crashed. By default the kubelet keeps exactly one terminated container with its logs.
- `kubectl describe pod` → `Last State: Terminated, Reason: Error, Exit Code: 1` tells you the **app** exited, not Kubernetes.
- Your fix usually rolls out a **new pod** — and the old pod's logs go with it. Read `-p` first; ship logs somewhere if you need history.

---

## The problem

The pod restarts every minute or so, but the log looks fine:

```console
$ kubectl get pods
NAME                               READY   STATUS    RESTARTS      AGE
reindeer-tracker-5cd6f5f9b-8zmvh   1/1     Running   3 (41s ago)   2m25s

$ kubectl logs deploy/reindeer-tracker
starting reindeer-tracker v1.4 … syncing sleigh position
```

(Real output from the short's terminal.) `Running`, a friendly start message — and a few seconds later the same pod shows `Error`, then `CrashLoopBackOff`, and `RESTARTS` goes up by one.

## What CrashLoopBackOff actually is

`CrashLoopBackOff` is not an error of its own. It means the kubelet is **waiting** before the next restart of a container that keeps failing. The delay grows exponentially — 10 s, 20 s, 40 s, … — capped at 5 minutes, and resets once the container has run for 10 minutes without problems ([Pod Lifecycle](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#container-restarts)). Newer releases let you tune this: the alpha gate `ReduceDefaultCrashLoopBackOffDecay` (v1.33) shortens the defaults to 1 s … 60 s, and `KubeletCrashLoopBackOffMax` (beta since v1.35) sets a per-node maximum ([same page](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#container-restarts)).

`CrashLoopBackOff` is also only what kubectl shows in the STATUS column — the pod's phase stays `Running` the whole time ([Pod Lifecycle — Pod phase](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-phase)). That detail comes back in the finale (XMAS26 5/5).

## Why the logs look healthy

A restart doesn't reboot the old container; the kubelet starts a **new instance** of it, with a fresh log. `kubectl logs` asks the kubelet, which reads the log file of the current instance ([Logging Architecture](https://kubernetes.io/docs/concepts/cluster-administration/logging/)). Right after a restart, that log only contains the start-up line — the crash happened in the instance before.

Timing matters, though: while the pod sits in `CrashLoopBackOff`, no new instance has started yet, so the "current" one *is* the crashed one and plain `kubectl logs` shows the crash. That's why this bug feels random — it depends on when you look.

## kubectl logs --previous

`-p, --previous` prints the logs of the previous instance of the container, if it exists ([kubectl logs reference](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_logs/)):

```console
$ kubectl logs deploy/reindeer-tracker --previous
starting reindeer-tracker v1.4 … syncing sleigh position
FATAL: env ROUTE_API_URL not set – cannot sync sleigh position
```

There's the bug. And "previous" means exactly one: by default, if a container restarts, the kubelet keeps **one terminated container with its logs**; if the pod is evicted, its containers and their logs are gone ([Logging Architecture](https://kubernetes.io/docs/concepts/cluster-administration/logging/)). In multi-container pods, add `-c <container>` — the docs' own debugging guide uses exactly `kubectl logs ${POD_NAME} -c ${CONTAINER_NAME} --previous` ([Debug Running Pods](https://kubernetes.io/docs/tasks/debug/debug-application/debug-running-pod/)).

## Read Last State before you guess

`kubectl describe pod` tells you *how* the last instance ended:

```console
$ kubectl describe pod -l app=reindeer-tracker | grep -A4 "Last State"
    Last State:     Terminated
      Reason:       Error
      Exit Code:    1
```

`Reason: Error` with a non-zero exit code means the process exited on its own — an application problem, as in the docs' example of a crashing container ([Debug Running Pods](https://kubernetes.io/docs/tasks/debug/debug-application/debug-running-pod/)). Compare `Reason: OOMKilled` with exit code 137: there the container was killed because it ran out of memory ([Assign Memory Resources](https://kubernetes.io/docs/tasks/configure-pod-container/assign-memory-resource/)). Different cause, different fix.

You can also make the crash reason part of the pod status itself. With `terminationMessagePolicy: FallbackToLogsOnError`, Kubernetes uses the last chunk of log output as the termination message when the container fails without writing one (up to 2048 bytes or 80 lines) ([Determine the Reason for Pod Failure](https://kubernetes.io/docs/tasks/debug/debug-application/determine-reason-pod-failure/)):

```yaml
containers:
- name: tracker
  image: busybox:1.37
  terminationMessagePolicy: FallbackToLogsOnError
```

{% raw %}
```bash
kubectl get pod <pod> -o go-template='{{range .status.containerStatuses}}{{.lastState.terminated.message}}{{end}}'
```
{% endraw %}

## Where these logs live

By default the kubelet has the container runtime write logs into `/var/log/pods` on the node ([Logging Architecture](https://kubernetes.io/docs/concepts/cluster-administration/logging/)). On a containerd node you'll find one directory per pod and container, with files named after the restart count (`2.log`, `3.log`, …) — that's the "current" and "previous" from above. Logs are rotated per container: `containerLogMaxSize` (default 10Mi) and `containerLogMaxFiles` (default 5) in the kubelet configuration — and `kubectl logs` only returns the latest file ([same page](https://kubernetes.io/docs/concepts/cluster-administration/logging/#log-rotation)).

## The fix deletes the evidence

The fix here is one command:

```console
$ kubectl set env deploy/reindeer-tracker ROUTE_API_URL=http://route-api:8080
deployment.apps/reindeer-tracker env updated
$ kubectl logs deploy/reindeer-tracker
starting reindeer-tracker v1.4 … syncing sleigh position
route api: http://route-api:8080 – sleigh position synced
```

Changing the pod template rolls out a **new pod**. The old pod — including its one kept terminated container — is deleted. `kubectl logs -p` on the new pod has nothing to show. Same story after `kubectl delete pod`, a node drain or an eviction.

If you need history, it has to leave the node. Kubernetes doesn't provide native storage for log data; the docs list a node-level logging agent, a sidecar, or pushing directly from the application as the common patterns ([Logging Architecture — cluster-level logging](https://kubernetes.io/docs/concepts/cluster-administration/logging/#cluster-level-logging-architectures)). A node agent shipping to a backend such as Loki or OpenSearch is the usual setup. Two things to keep in mind there: logs regularly contain things that shouldn't be public, and reading them is an RBAC permission of its own — the `pods/log` subresource ([RBAC — referring to resources](https://kubernetes.io/docs/reference/access-authn-authz/rbac/#referring-to-resources)):

```yaml
rules:
- apiGroups: [""]
  resources: ["pods", "pods/log"]
  verbs: ["get", "list"]
```

## The CKA habit

Troubleshooting is the largest CKA domain (30 %), and "Manage and evaluate container output streams" is one of its competencies ([CKA exam page](https://training.linuxfoundation.org/certification/certified-kubernetes-administrator-cka/)). The habit that saves points and production incidents alike: **read `kubectl logs -p` and `Last State` before you delete, restart or redeploy anything.** Once the pod is gone, so is the answer.

## Try it yourself (k3s)

The lab scripts are in [kubetldr-labs/xmas26-02-crashloop-previous](https://github.com/zahlenhelfer/kubetldr-labs/tree/main/xmas26-02-crashloop-previous). You need a Linux machine or VM, `sudo`, and **kubectl installed before k3s** ([Install kubectl on Linux](https://kubernetes.io/docs/tasks/tools/install-kubectl-linux/)) — the k3s installer only adds its own `kubectl` if none exists yet ([k3s environment variables](https://docs.k3s.io/reference/env-variables)).

```bash
git clone https://github.com/zahlenhelfer/kubetldr-labs.git
cd kubetldr-labs/xmas26-02-crashloop-previous
./k3s-setup.sh                      # k3s + the crashing tracker; waits until RESTARTS >= 3
sudo -i
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml   # admin kubeconfig: root on the node only, never copy it
kubectl logs deploy/reindeer-tracker -n reindeer
```

Task and solution are in the lab's README; check with `./k3s-verify.sh`, remove everything with `./k3s-cleanup.sh`. The kind-based lab the short was recorded with is in the same folder.

<!-- TODO before publishing: run k3s-setup.sh on a fresh VM and confirm the outputs above. -->

## Sources

- [Pod Lifecycle](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/) — container restarts, back-off delays and feature gates, pod phase vs. STATUS
- [Logging Architecture](https://kubernetes.io/docs/concepts/cluster-administration/logging/) — one kept terminated container, `/var/log/pods`, rotation, cluster-level logging
- [kubectl logs reference](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_logs/) — `--previous`, `-c`, `--tail`, `--since`
- [Debug Running Pods](https://kubernetes.io/docs/tasks/debug/debug-application/debug-running-pod/) — logs of a crashed container, restart count, Last State example
- [Determine the Reason for Pod Failure](https://kubernetes.io/docs/tasks/debug/debug-application/determine-reason-pod-failure/) — termination messages, `FallbackToLogsOnError`
- [Assign Memory Resources to Containers and Pods](https://kubernetes.io/docs/tasks/configure-pod-container/assign-memory-resource/) — `OOMKilled`, exit code 137
- [Using RBAC Authorization](https://kubernetes.io/docs/reference/access-authn-authz/rbac/#referring-to-resources) — the `pods/log` subresource
- [Certified Kubernetes Administrator (CKA)](https://training.linuxfoundation.org/certification/certified-kubernetes-administrator-cka/) — domains and competencies
- [Install and Set Up kubectl on Linux](https://kubernetes.io/docs/tasks/tools/install-kubectl-linux/), [K3s environment variables](https://docs.k3s.io/reference/env-variables), [K3s Cluster Access](https://docs.k3s.io/cluster-access) — lab setup and the admin kubeconfig
