---
layout: post
title: "Pending with idle nodes: the scheduler counts requests, not usage"
date: 2026-12-13 09:00:00 +0100
categories: [kubernetes]
tags: [kubernetes, scheduling, resources, requests, troubleshooting, k3s, cka]
description: "Why a pod stays Pending with 'Insufficient cpu' while kubectl top shows idle nodes, how to read the FailedScheduling event, and where requests, allocatable and limits come in."
published: true
episode: "XMAS26 3/5"
# youtube_id: ""  # TODO: add the short ID once it is live
---

> **Companion post to the kube tl;dr short "XMAS26 3/5 — Pending all night".**
> The short gives you the 60-second version. This post adds the context — and a k3s lab to try it.

## TL;DR

- The scheduler places pods by their **requests**, compared against each node's **allocatable** resources. Actual usage plays no role.
- `Insufficient cpu` on idle nodes means: the CPU is **booked**, not busy. `kubectl top` can't show that — `kubectl describe node` → **Allocated resources** can.
- Read the `FailedScheduling` event node by node: it tells you *why each* node was rejected.
- Fix the requests, not the nodes: request what the app really needs. And watch out — a limit without a request becomes the request.

---

## The problem

A new pod has been `Pending` for a while, and the nodes are bored:

```console
$ kubectl get pods
NAME                          READY   STATUS    RESTARTS   AGE
gift-wrapper-p2sd8            1/1     Running   0          17s
gift-wrapper-x9l9p            1/1     Running   0          17s
toy-painter-6c89bd885f-q684f  0/1     Pending   0          16s

$ kubectl top nodes
NAME                        CPU(cores)   CPU(%)   MEMORY(bytes)   MEMORY(%)
sleigh-prod-control-plane   208m         2%       785Mi           9%
sleigh-prod-worker          35m          0%       181Mi           2%
sleigh-prod-worker2         35m          0%       170Mi           2%
```

(Real output from the short's terminal.) Two workers using 35 millicores each — and the toy-painter won't start.

## Pending means "no node found"

If the scheduler can't find a node where a pod fits, the pod stays unscheduled until a place can be found, and every failed attempt produces an event ([Resource Management for Pods and Containers](https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/)). So the first stop is always the event:

```console
$ kubectl describe pod -l app=toy-painter | tail -3
  Warning  FailedScheduling  25s  default-scheduler  0/3 nodes are available: 1 node(s) had untolerated taint(s), 2 Insufficient cpu. preemption: 0/3 nodes are available: 1 Preemption is not helpful for scheduling, 2 No preemption victims found for incoming pod.
```

Read it as a per-node verdict, three nodes, three reasons:

- **1 node had an untolerated taint** — the control plane. kubeadm (and kind, which uses kubeadm) taints it with `node-role.kubernetes.io/control-plane:NoSchedule`, so regular pods don't land there ([Creating a cluster with kubeadm — control plane node isolation](https://kubernetes.io/docs/setup/production-environment/tools/kubeadm/create-cluster-kubeadm/)). Expected, not the problem.
- **2 Insufficient cpu** — both workers. That's the real finding.
- **The preemption part** is the scheduler checking whether evicting lower-priority pods would make room ([Pod Priority and Preemption](https://kubernetes.io/docs/concepts/scheduling-eviction/pod-priority-preemption/)). It wouldn't, so nothing is evicted.

## Requests, not usage

Each container can request CPU and memory. The scheduler makes sure that, per resource, the **sum of the requests** of all pods on a node stays below what the node can offer — and the docs are explicit that it refuses a node even when actual usage there is very low, to protect against later peaks ([Resource Management for Pods and Containers](https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/)).

What a node "can offer" is its **allocatable** amount, not its raw capacity: the kubelet subtracts `kubeReserved`, `systemReserved` and the eviction thresholds from capacity, and the scheduler treats the result as the space for pods ([Reserve Compute Resources for System Daemons](https://kubernetes.io/docs/tasks/administer-cluster/reserve-compute-resources/)). In the lab, each worker is set to exactly 4 allocatable CPUs — four stools on a workbench.

CPU is counted in cores: `1` = one core, `0.1` = `100m` (millicpu) ([same page](https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/#meaning-of-cpu)). Now look at what is booked:

```console
$ kubectl describe node sleigh-prod-worker | grep -A 8 'Allocated resources'
Allocated resources:
  (Total limits may be over 100 percent, i.e., overcommitted.)
  Resource           Requests      Limits
  --------           --------      ------
  cpu                2800m (70%)   0 (0%)
  memory             50Mi (0%)     0 (0%)
  ...
```

2800m of 4000m are requested — mostly by `gift-wrapper`, which books a lot and does nothing. 1200m are left, the toy-painter asks for `cpu: 2` (2000m): no fit, on either worker. The docs walk through exactly this calculation in their own example ([Resource Management — troubleshooting](https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/#troubleshooting)).

## Why kubectl top can't answer this

`kubectl top` reads the Metrics API, which needs metrics-server and offers only a minimal set of CPU and memory metrics, mainly to feed autoscalers ([Resource metrics pipeline](https://kubernetes.io/docs/tasks/debug/debug-cluster/resource-metrics-pipeline/)). CPU there is average usage over a time window. That's **usage** — the scheduler never looks at it. Idle nodes and `Insufficient cpu` are not a contradiction; they're two different numbers.

## The fix

The painter really needs one CPU, so:

```console
$ kubectl set resources deploy/toy-painter --requests=cpu=1
deployment.apps/toy-painter resource requirements updated
$ kubectl rollout status deploy/toy-painter
deployment "toy-painter" successfully rolled out
```

In a real cluster, the over-booked workload is usually the better place to fix: `gift-wrapper` reserves almost three cores it never uses. Base requests on measured usage (that's where `kubectl top` and your monitoring *are* useful), not on guesses.

One trap to know: if a container sets a **limit but no request** — and no admission mechanism such as a LimitRange adds a default — Kubernetes copies the limit into the request ([Resource Management for Pods and Containers](https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/#requests-and-limits)). A generous `limits.cpu: 4` without a request quietly books four cores for scheduling.

## The CKA habit

"Monitor cluster and application resource usage" is a competency of the CKA's largest domain, Troubleshooting (30 %) ([CKA exam page](https://training.linuxfoundation.org/certification/certified-kubernetes-administrator-cka/)). When a pod is `Pending`: read the event first, then compare **Requests** in `kubectl describe node` with what the pod asks for. Don't trust `top` for scheduling questions.

## Try it yourself (k3s)

The lab scripts are in [kubetldr-labs/xmas26-03-pending-requests](https://github.com/zahlenhelfer/kubetldr-labs/tree/main/xmas26-03-pending-requests). You need a Linux VM with **at least 4 vCPUs**, `sudo`, and **kubectl installed before k3s** ([Install kubectl on Linux](https://kubernetes.io/docs/tasks/tools/install-kubectl-linux/)). The setup reserves the CPUs above four for the system via a k3s config drop-in, so the node offers exactly four allocatable CPUs ([K3s configuration](https://docs.k3s.io/installation/configuration)); metrics-server is one of the components k3s ships by default ([K3s packaged components](https://docs.k3s.io/installation/packaged-components)).

```bash
git clone https://github.com/zahlenhelfer/kubetldr-labs.git
cd kubetldr-labs/xmas26-03-pending-requests
./k3s-setup.sh                      # k3s, 4 allocatable CPUs, gift-wrapper + a Pending toy-painter
sudo -i
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml   # admin kubeconfig: root on the node only, never copy it
kubectl describe pod -n workshop -l app=toy-painter
```

One difference to the short: k3s runs a single node here, and k3s server nodes are schedulable by default ([K3s HA docs](https://docs.k3s.io/datastore/ha)), so there's no taint in the message — expect `0/1 nodes are available: 1 Insufficient cpu.` Task and solution are in the lab's README; check with `./k3s-verify.sh`, remove everything with `./k3s-cleanup.sh`.

<!-- TODO before publishing: run k3s-setup.sh on a fresh 4-vCPU VM and confirm the event text above. -->

## Sources

- [Resource Management for Pods and Containers](https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/) — scheduling by requests, CPU units, limit-without-request, FailedScheduling, Allocated resources
- [Reserve Compute Resources for System Daemons](https://kubernetes.io/docs/tasks/administer-cluster/reserve-compute-resources/) — capacity vs. allocatable
- [Resource metrics pipeline](https://kubernetes.io/docs/tasks/debug/debug-cluster/resource-metrics-pipeline/) — Metrics API, metrics-server, what `kubectl top` measures
- [Creating a cluster with kubeadm](https://kubernetes.io/docs/setup/production-environment/tools/kubeadm/create-cluster-kubeadm/) — the control-plane taint
- [Pod Priority and Preemption](https://kubernetes.io/docs/concepts/scheduling-eviction/pod-priority-preemption/) — the preemption part of the event
- [Certified Kubernetes Administrator (CKA)](https://training.linuxfoundation.org/certification/certified-kubernetes-administrator-cka/) — domains and competencies
- [K3s configuration](https://docs.k3s.io/installation/configuration), [K3s packaged components](https://docs.k3s.io/installation/packaged-components), [K3s HA docs](https://docs.k3s.io/datastore/ha), [K3s Cluster Access](https://docs.k3s.io/cluster-access) — lab setup and the admin kubeconfig
