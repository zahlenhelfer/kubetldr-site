---
layout: post
title: "kubectl create vs. kubectl apply: same YAML, opposite behavior"
date: 2027-01-05 09:00:00 +0100
categories: [kubernetes]
tags: [kubernetes, kubectl, ci-cd, gitops, k3s, cka, ckad]
description: "Why kubectl create fails where kubectl apply succeeds, what the three-way merge and the last-applied annotation do, and when create is the better choice in CI/CD."
published: true
episode: "EP 01"
command: "kubectl create vs apply"
# youtube_id: ""  # TODO: add the short ID once it is live
---

> **Companion post to the kube tl;dr short "EP01 — kubectl create vs apply: one fails, one doesn't".**
> The short gives you the 45-second version. This post adds the context — and a k3s lab to try it.

## TL;DR

- `kubectl create` is **imperative**: "make this object". If it exists, you get `AlreadyExists` and exit code 1.
- `kubectl apply` is **declarative**: "make the cluster look like this file". Missing objects are created, existing ones get **only the difference** patched, a second run prints `unchanged`.
- In pipelines, `create` is a **safety net** for things that must be new; `apply` is for **everything that evolves**.

---

## The problem

One manifest, a Deployment that already exists, two commands:

```console
$ kubectl create -f web.yaml
Error from server (AlreadyExists): error when creating "web.yaml": deployments.apps "web" already exists
$ echo $?
1

$ kubectl apply -f web.yaml
deployment.apps/web unchanged
```

(Real output, kubectl v1.37.) Neither command is broken. `create` asks *"is this new?"*, `apply` asks *"does the cluster match this file?"*.

## Three ways to manage objects

The Kubernetes docs distinguish imperative commands (`kubectl create deployment …`), imperative object configuration (`kubectl create -f`, `kubectl replace -f`) and declarative object configuration (`kubectl apply -f`) ([Kubernetes Object Management](https://kubernetes.io/docs/concepts/overview/working-with-objects/object-management/)).

## kubectl create: only if it's new

`create` sends a plain create request. An object with the same name in the same namespace makes the API server answer with a conflict, kubectl prints `AlreadyExists` and exits non-zero. Three places where that's exactly what you want:

```bash
# 1. CI guard: fails if the PR namespace survived the last cleanup
kubectl create namespace "pr-${PR_NUMBER}"

# 2. Scaffolding: a correct manifest skeleton in seconds (a CKA/CKAD classic)
kubectl create deployment web --image=nginx:1.27 --replicas=2 --dry-run=client -o yaml > web.yaml

# 3. One-shot Jobs per pipeline run
kubectl create -f migrate-job.yaml
```

`create` never updates. The imperative update, `kubectl replace -f`, replaces the existing spec and drops every change to the object that's missing from your file ([same page](https://kubernetes.io/docs/concepts/overview/working-with-objects/object-management/)).

## kubectl apply: make it look like this

`apply` creates what's missing and patches what exists. It also clears fields you **removed** from the file ([Declarative Management](https://kubernetes.io/docs/tasks/manage-kubernetes-objects/declarative-config/)) — and to know what you removed, it needs a memory: the annotation `kubectl.kubernetes.io/last-applied-configuration` on the live object.

On every run kubectl compares three versions — your file, the last-applied annotation, the live object ([kubectl field merge semantics](https://kubectl.docs.kubernetes.io/references/architecture/field_merge_semantics/)):

| Field is … | apply does |
|---|---|
| in the file | set it (file wins) |
| not in the file, but in last-applied | **delete it** — you removed it |
| not in the file, not in last-applied | **leave it** — someone else owns it (a controller, an HPA scaling `replicas`) |

The full lifecycle:

```console
$ kubectl apply -f web.yaml
deployment.apps/web created
$ sed -i 's/replicas: 2/replicas: 5/' web.yaml
$ kubectl diff -f web.yaml
…
-  replicas: 2
+  replicas: 5
$ kubectl apply -f web.yaml
deployment.apps/web configured
$ kubectl apply -f web.yaml
deployment.apps/web unchanged
```

`kubectl diff` exits with 1 when there are differences — handy as a drift check in CI. It sends a dry-run request to the API server, so the identity running it needs PATCH, CREATE and UPDATE permissions ([Declarative Management](https://kubernetes.io/docs/tasks/manage-kubernetes-objects/declarative-config/)).

## Mixing create and apply

Apply an object that was made with plain `create`:

```console
$ kubectl apply -f web.yaml
Warning: resource deployments/web is missing the kubectl.kubernetes.io/last-applied-configuration annotation which is required by kubectl apply. kubectl apply should only be used on resources created declaratively by either kubectl create --save-config or kubectl apply. The missing annotation will be patched automatically.
deployment.apps/web configured
```

It works, but for this first run kubectl has no "last time" to compare against. Decide per object instead: long-lived → `apply` from day one; one-shot → `create` and never apply it.

The same logic covers `kubectl edit`, `scale` or `set image` on applied objects: those changes aren't in your file. Put them in the file — it's your source of truth.

## Decision guide

| Situation | Use |
|---|---|
| Long-lived app, config in Git | `apply` |
| Pipeline step must create something new | `create` |
| One-off Job per pipeline run | `create` |
| Manifest skeleton | `create … --dry-run=client -o yaml` |

## The CKA habit

The CKA is a performance-based exam on the command line, currently based on Kubernetes v1.37 ([CKA exam page](https://training.linuxfoundation.org/certification/cka/)). Two habits pay off there and in production alike: **generate YAML with `--dry-run=client -o yaml`** instead of typing it, and **use `kubectl apply -f` when you edit and re-submit a manifest** — a second `create -f` on the same object just costs you an `AlreadyExists`.

## Try it yourself (k3s)

The lab scripts are in [kubetldr-labs/ep01-create-vs-apply](https://github.com/zahlenhelfer/kubetldr-labs/tree/main/ep01-create-vs-apply). You need a Linux machine or VM, `sudo`, and **kubectl installed before k3s** ([Install kubectl on Linux](https://kubernetes.io/docs/tasks/tools/install-kubectl-linux/)) — the k3s installer only adds its own `kubectl` if none exists yet ([k3s environment variables](https://docs.k3s.io/reference/env-variables)).

```bash
git clone https://github.com/zahlenhelfer/kubetldr-labs.git
cd kubetldr-labs/ep01-create-vs-apply
./k3s-lab.sh        # k3s + the lab: AlreadyExists, the warning, created/diff/configured/unchanged
./k3s-cleanup.sh    # remove k3s
```

The script runs kubectl as root with the k3s admin kubeconfig (`/etc/rancher/k3s/k3s.yaml`) — fine on a lab VM, never something to copy around ([K3s Cluster Access](https://docs.k3s.io/cluster-access)). A kind-based `lab.sh` with the same steps is in the same folder.

<!-- TODO before publishing: run k3s-lab.sh on a fresh VM (outputs above are from kubectl v1.37.3 against a v1.37.0 API server). -->

## Sources

- [Kubernetes Object Management](https://kubernetes.io/docs/concepts/overview/working-with-objects/object-management/) — the three techniques, `replace` drops changes
- [Declarative Management of Kubernetes Objects Using Configuration Files](https://kubernetes.io/docs/tasks/manage-kubernetes-objects/declarative-config/) — apply, last-applied-configuration, removed fields, `diff` permissions
- [kubectl field merge semantics](https://kubectl.docs.kubernetes.io/references/architecture/field_merge_semantics/) — the three-way merge rules
- [Certified Kubernetes Administrator (CKA)](https://training.linuxfoundation.org/certification/cka/) — exam format and Kubernetes version
- [Install and Set Up kubectl on Linux](https://kubernetes.io/docs/tasks/tools/install-kubectl-linux/), [K3s environment variables](https://docs.k3s.io/reference/env-variables), [K3s Cluster Access](https://docs.k3s.io/cluster-access) — lab setup and the admin kubeconfig
