---
layout: post
title: "Pre-flight check: five kubectl commands before you call a cluster healthy"
date: 2026-12-24 09:00:00 +0100
categories: [kubernetes]
tags: [kubernetes, kubectl, troubleshooting, field-selectors, custom-columns, events, k3s, cka]
description: "The XMAS26 finale: five quick checks in the order of the four doors — what each one proves, what green looks like, and what a checklist like this can't tell you."
published: true
episode: "XMAS26 5/5"
# youtube_id: ""  # TODO: add the short ID once it is live
---

> **Companion post to the kube tl;dr short "XMAS26 5/5 — Final check before take-off".**
> The short gives you the 50-second version. This post explains each check — and links back to the four doors.

## TL;DR

```bash
kubectl get nodes                                                                   # 1 right cluster, all Ready
kubectl get pods -A -o 'custom-columns=POD:.metadata.name,RESTARTS:.status.containerStatuses[*].restartCount'   # 2 restarts
kubectl get pods -A --field-selector=status.phase!=Running,status.phase!=Succeeded  # 3 nothing stuck
kubectl -n paddock exec deploy/reindeer -- pg_isready -h sleigh-db                  # 4 the app reaches its DB by name
kubectl events -A --types=Warning                                                   # 5 no warnings
```

- Each check is green when the problem of one earlier door is **absent**: wrong cluster, crash loop, Pending, DNS.
- Checks 2 and 3 look redundant but aren't: a crash-looping pod still has the phase `Running`.
- The rule that bookends the series: **start every task with the context — and end it with a check.**

---

## The checklist

| # | Check | Green looks like | Door |
|---|---|---|---|
| 1 | `kubectl get nodes` + the context in the prompt | right cluster, all `Ready` | [1/5 — kubeconfig]({% post_url 2026-11-29-localhost-8080-refused-kubeconfig %}) |
| 2 | restarts per pod (custom columns) | `0` everywhere | [2/5 — CrashLoopBackOff]({% post_url 2026-12-06-crashloopbackoff-kubectl-logs-previous %}) |
| 3 | pods neither Running nor Succeeded | `No resources found` | [3/5 — Pending]({% post_url 2026-12-13-pending-insufficient-cpu-requests-vs-usage %}) |
| 4 | the app reaches its database by name | `accepting connections` | [4/5 — NetworkPolicy + DNS]({% post_url 2026-12-20-networkpolicy-egress-blocks-dns %}) |
| 5 | warning events | `No events found.` | anything else |

The order follows the doors on purpose: by the end, you have re-checked every problem of the series.

## 1 — Right cluster, nodes Ready

```console
[sleigh-prod]
$ kubectl get nodes
NAME                        STATUS   ROLES           AGE   VERSION
sleigh-prod-control-plane   Ready    control-plane   19h   v1.37.0
sleigh-prod-worker          Ready    <none>          19h   v1.37.0
sleigh-prod-worker2         Ready    <none>          19h   v1.37.0
```

(Real output, like everything below.) The first line is the prompt, not the command: it shows the current context, so "right cluster?" is answered before anything runs. Without such a prompt, `kubectl config current-context` does the job ([kubectl quick reference](https://kubernetes.io/docs/reference/kubectl/quick-reference/)). The `VERSION` column is the kubelet version per node — handy to spot a node that was missed in an upgrade.

## 2 — Restarts per pod

```console
$ kubectl get pods -A -o custom-columns=POD:.metadata.name,RESTARTS:.status.containerStatuses[*].restartCount
POD                                                 RESTARTS
coredns-559f6c778d-6xmm5                            0
coredns-559f6c778d-zm2zv                            0
etcd-sleigh-prod-control-plane                      0
...
toy-painter-798f8c99-lbzjd                          0
```

`-o custom-columns=<spec>` prints only the fields you ask for, as a table ([kubectl reference — custom columns](https://kubernetes.io/docs/reference/kubectl/#custom-columns)). Plain `kubectl get pods -A` has a RESTARTS column too, but six columns wide — custom columns turn it into the one answer you need. In zsh, quote the argument: `[*]` is a glob there.

Why this check exists next to check 3: `CrashLoopBackOff` is only a value kubectl shows in the STATUS column; the pod's **phase** stays `Running` while it crash-loops ([Pod Lifecycle — pod phase](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-phase)). A phase filter can't see a crash loop — the restart count can. Keep in mind it counts over the pod's lifetime: a restart from last week still shows. `kubectl get pods` adds the age of the last restart (`3 (41s ago)`), which tells you whether it's still happening.

## 3 — Nothing stuck

```console
$ kubectl get pods -A --field-selector=status.phase!=Running,status.phase!=Succeeded
No resources found
```

Field selectors support `=`, `==` and `!=`, and they can be chained as a **comma-separated list — every condition must match** ([Field Selectors](https://kubernetes.io/docs/concepts/overview/working-with-objects/field-selectors/#chained-selectors)). So this shows pods that are not Running **and** not Succeeded: `Pending`, `Failed`, `Unknown`. With plain `status.phase!=Running`, every completed Job pod would show up too — the lab's `load-gifts` Job demonstrates it. Set-based operators like `notin` aren't supported for field selectors, which is why the condition is written twice ([same page](https://kubernetes.io/docs/concepts/overview/working-with-objects/field-selectors/#supported-operators)).

## 4 — A smoke test from where the app runs

```console
$ kubectl -n paddock exec deploy/reindeer -- pg_isready -h sleigh-db
sleigh-db:5432 - accepting connections
```

This is the only app-specific check, and deliberately so: cluster-wide checks can't see that one namespace's NetworkPolicy blocks DNS. Testing **by name, from inside the app's pod** goes through exactly the path that broke in 4/5 — the lookup, the policy, the connection. Without a client in the image, a throwaway pod with `nslookup` in the same namespace does the same job, as in the DNS debugging guide ([Debugging DNS Resolution](https://kubernetes.io/docs/tasks/administer-cluster/dns-debugging-resolution/)).

## 5 — Warning events

```console
$ kubectl events -A --types=Warning
No events found.
```

`kubectl events` prints the most important fields of events in a table, and `--types` limits the output to the given types ([kubectl events reference](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_events/)). `FailedScheduling` from 3/5 and `BackOff` from 2/5 are both Warning events — they would have shown up here.

One caveat: the API server keeps events for one hour by default (`--event-ttl`, default `1h0m0s`) ([kube-apiserver reference](https://kubernetes.io/docs/reference/command-line-tools-reference/kube-apiserver/)). "No warnings" means "none in the last hour", not "never".

## What a checklist can't tell you

Five green lines are a snapshot, not monitoring. Restart counts survive the problem that caused them, events expire, and check 4 only covers the one app you tested. Treat the list as the last look before you touch something — or before you say "done" — and let your monitoring watch the rest.

## The CKA habit

The exam hands you a different machine for every task: the current CKA names a designated host per task that you `ssh` into, and you `exit` back to the base system afterwards ([Important Instructions: CKA and CKAD](https://docs.linuxfoundation.org/tc-docs/certification/tips-cka-and-ckad)). That's where the rule from 1/5 and 5/5 comes from: **start every task with the context** — right host, right cluster — **and end it with a check**: one `get` or `describe` that proves the task is really done, before you move on.

## Try it yourself (k3s)

The lab scripts are in [kubetldr-labs/xmas26-05-preflight-check](https://github.com/zahlenhelfer/kubetldr-labs/tree/main/xmas26-05-preflight-check). You need a Linux machine or VM, `sudo`, and **kubectl installed before k3s** ([Install kubectl on Linux](https://kubernetes.io/docs/tasks/tools/install-kubectl-linux/)).

```bash
git clone https://github.com/zahlenhelfer/kubetldr-labs.git
cd kubetldr-labs/xmas26-05-preflight-check
./k3s-setup.sh                      # k3s in the green state: paddock with the fixed lockdown, a finished Job, ...
sudo -i
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml   # admin kubeconfig: root on the node only, never copy it
cd <the lab folder> && ./preflight.sh         # the five checks
```

On k3s, check 1 shows one node, and check 2 also lists k3s' own finished `helm-install-*` job pods — which check 3 rightly ignores, because they are `Succeeded`. Remove everything with `./k3s-cleanup.sh`.

<!-- TODO before publishing: run k3s-setup.sh and preflight.sh on a fresh VM and confirm the outputs above. -->

Merry Christmas — and see you in 2027, when kube tl;dr goes weekly.

## Sources

- [Pod Lifecycle](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-phase) — pod phase vs. the STATUS column
- [Field Selectors](https://kubernetes.io/docs/concepts/overview/working-with-objects/field-selectors/) — operators, chained selectors
- [kubectl reference — custom columns](https://kubernetes.io/docs/reference/kubectl/#custom-columns) and [kubectl quick reference](https://kubernetes.io/docs/reference/kubectl/quick-reference/)
- [kubectl events reference](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_events/) — `--types`, `-A`
- [kube-apiserver reference](https://kubernetes.io/docs/reference/command-line-tools-reference/kube-apiserver/) — `--event-ttl`
- [Debugging DNS Resolution](https://kubernetes.io/docs/tasks/administer-cluster/dns-debugging-resolution/) — testing name resolution from a pod
- [Important Instructions: CKA and CKAD](https://docs.linuxfoundation.org/tc-docs/certification/tips-cka-and-ckad) — current exam environment
- [Install and Set Up kubectl on Linux](https://kubernetes.io/docs/tasks/tools/install-kubectl-linux/), [K3s Cluster Access](https://docs.k3s.io/cluster-access) — lab setup and the admin kubeconfig
