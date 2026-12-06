---
layout: post
title: "\"could not translate host name\": when your egress NetworkPolicy blocks DNS"
date: 2026-12-20 09:00:00 +0100
categories: [kubernetes]
tags: [kubernetes, networkpolicy, dns, coredns, security, troubleshooting, k3s, cka]
description: "Why an egress lockdown that allows the database still breaks the app, how to prove it's DNS in two commands, and how to write the DNS rule so the gate stays narrow."
published: true
episode: "XMAS26 4/5"
# youtube_id: ""  # TODO: add the short ID once it is live
---

> **Companion post to the kube tl;dr short "XMAS26 4/5 — The lockdown".**
> The short gives you the 60-second version. This post adds the context — and a k3s lab to try it.

## TL;DR

- Once a NetworkPolicy selects a pod for **egress**, everything it doesn't list is blocked — and the **DNS lookup is egress too**.
- Two commands prove it: connect **by IP** (works) and **by name** (fails). IP works, name fails → it's DNS.
- Fix: one more egress rule to the CoreDNS pods (`k8s-app: kube-dns` in `kube-system`), UDP **and** TCP 53 — with both selectors in **one** list item, so the gate stays narrow.
- Keep the lockdown. Default-deny egress is good practice; "allow DNS" is simply its first building block.

---

## The problem

The app can't find its database, although everything is up:

```console
$ kubectl logs deploy/reindeer --tail=1
could not translate host name "sleigh-db"

$ kubectl get pods -o custom-columns=POD:.metadata.labels.app,STATUS:.status.phase
POD            STATUS
reindeer       Running
sleigh-db      Running
spare-sleigh   Running
```

(Real output from the short's terminal.) The namespace has a lockdown policy: egress only to the databases, port 5432. So it *should* work:

```yaml
spec:
  podSelector: {}            # every pod in the namespace
  policyTypes: [Egress]
  egress:
  - to:
    - podSelector:
        matchLabels:
          tier: sleigh
    ports:
    - protocol: TCP
      port: 5432
```

## IP works, name fails

Take DNS out of the equation by connecting to the Service IP directly:

```console
$ kubectl exec deploy/reindeer -- pg_isready -h 10.96.2.103
10.96.2.103:5432 - accepting connections

$ kubectl exec deploy/reindeer -- pg_isready -h sleigh-db
sleigh-db:5432 - no response
command terminated with exit code 2
```

The database path is fine. The name is the problem. (With Alpine/musl, `psql` reports the timeout as `could not translate host name … Try again`; glibc-based images word it differently.)

## Why: the lookup is egress

A pod doesn't resolve names itself. Its `/etc/resolv.conf` points at the cluster DNS Service — named `kube-dns` for backward compatibility — and behind it run the CoreDNS pods, labelled `k8s-app: kube-dns` ([Debugging DNS Resolution](https://kubernetes.io/docs/tasks/administer-cluster/dns-debugging-resolution/)). So every lookup is a UDP (or TCP) packet **from your pod to port 53 of a pod in `kube-system`** — an egress connection like any other.

And the rules for egress are strict: a pod is isolated for egress as soon as any policy that selects it lists `Egress` in `policyTypes`; from then on, only connections in some policy's `egress` list are allowed (replies to them are allowed implicitly) ([Network Policies](https://kubernetes.io/docs/concepts/services-networking/network-policies/)). The docs even warn about it under default-deny egress: such a policy also blocks DNS, and workloads that need it require an explicit allow ([same page](https://kubernetes.io/docs/concepts/services-networking/network-policies/#default-deny-all-egress-traffic)). Our lockdown is exactly that: default-deny plus one gate.

## The fix: a second, narrow gate

```yaml
  - to:
    - namespaceSelector:
        matchLabels:
          kubernetes.io/metadata.name: kube-system
      podSelector:
        matchLabels:
          k8s-app: kube-dns
    ports:
    - protocol: UDP
      port: 53
    - protocol: TCP
      port: 53
```

```console
$ kubectl apply -f lockdown-fixed.yaml
networkpolicy.networking.k8s.io/lockdown configured
$ kubectl exec deploy/reindeer -- pg_isready -h sleigh-db
sleigh-db:5432 - accepting connections
```

Three details make this rule correct rather than just working:

- **One list item, two selectors = AND.** `namespaceSelector` and `podSelector` in the same `to` element mean "pods with this label *in* namespaces with that label". Split into two elements, they mean *or* — here: every pod in `kube-system` *or* any `k8s-app: kube-dns` pod in the local namespace ([Network Policies — behavior of to and from selectors](https://kubernetes.io/docs/concepts/services-networking/network-policies/#behavior-of-to-and-from-selectors)). DNS would work, but the gate would be far too wide. When in doubt, `kubectl describe networkpolicy` shows how Kubernetes reads it.
- **`kubernetes.io/metadata.name`** is set by the API server on every namespace, with the namespace's name as value, and can't be changed — a reliable way to select a namespace by name ([Well-Known Labels](https://kubernetes.io/docs/reference/labels-annotations-taints/#kubernetes-io-metadata-name)).
- **UDP and TCP.** DNS normally uses UDP, but falls back to TCP, e.g. for large responses ([RFC 7766](https://www.rfc-editor.org/rfc/rfc7766)). Allow both.

## Ports are pod ports (usually)

The rule names the CoreDNS **pods**, yet the app talks to the `kube-dns` **Service IP**. That only matches if the plugin evaluates the policy after the Service address was translated to the pod address. Kubernetes doesn't define that order — it may differ between network plugins and Service implementations ([Network Policies](https://kubernetes.io/docs/concepts/services-networking/network-policies/)). In the lab (kind's built-in policy enforcement) it happens after the translation, so the rule sees the pod and its port.

That's also why the port must be the port the **DNS pods** listen on. Upstream CoreDNS and k3s use 53 ([k3s CoreDNS manifest](https://github.com/k3s-io/k3s/blob/master/manifests/coredns.yaml)); on OpenShift, the DNS pods listen on 5353, so a "port 53 only" rule isn't enough there ([Red Hat ACS ROX-25007](https://issues.redhat.com/browse/ROX-25007)).

Not needed, by the way: an ingress rule in `kube-system`. CoreDNS is only isolated for ingress if some policy with `Ingress` in `policyTypes` selects it ([Network Policies](https://kubernetes.io/docs/concepts/services-networking/network-policies/)). In a hardened cluster with a default-deny there, you'd need the matching ingress allow as well.

## The CKA habit

"Define and enforce Network Policies" and "Understand and use CoreDNS" are both competencies of the CKA domain Services & Networking (20 %) ([CKA exam page](https://training.linuxfoundation.org/certification/certified-kubernetes-administrator-cka/)). The habit: when a connection fails, **test by IP and by name** before touching anything. If only the name fails, check egress to port 53 first.

## Try it yourself (k3s)

The lab scripts are in [kubetldr-labs/xmas26-04-netpol-dns](https://github.com/zahlenhelfer/kubetldr-labs/tree/main/xmas26-04-netpol-dns). You need a Linux machine or VM, `sudo`, and **kubectl installed before k3s** ([Install kubectl on Linux](https://kubernetes.io/docs/tasks/tools/install-kubectl-linux/)). k3s enforces NetworkPolicies out of the box with its embedded controller, based on kube-router's netpol library ([K3s networking services](https://docs.k3s.io/networking/networking-services)), and its CoreDNS uses the same `k8s-app: kube-dns` label and port 53.

```bash
git clone https://github.com/zahlenhelfer/kubetldr-labs.git
cd kubetldr-labs/xmas26-04-netpol-dns
./k3s-setup.sh                      # k3s, the paddock, then the lockdown — waits until DNS fails
sudo -i
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml   # admin kubeconfig: root on the node only, never copy it
kubectl logs deploy/reindeer -n paddock --tail=3
```

Task and solution are in the lab's README; check with `./k3s-verify.sh`, remove everything with `./k3s-cleanup.sh`.

<!-- TODO before publishing: run k3s-setup.sh on a fresh VM and confirm that lockdown-fixed.yaml restores name resolution with k3s' embedded policy controller (Service DNAT before policy evaluation). -->

## Sources

- [Network Policies](https://kubernetes.io/docs/concepts/services-networking/network-policies/) — egress isolation, default-deny and DNS, AND vs. OR selectors, NAT ordering
- [Debugging DNS Resolution](https://kubernetes.io/docs/tasks/administer-cluster/dns-debugging-resolution/) — `kube-dns` Service, `k8s-app: kube-dns`, resolv.conf
- [Well-Known Labels, Annotations and Taints](https://kubernetes.io/docs/reference/labels-annotations-taints/#kubernetes-io-metadata-name) — `kubernetes.io/metadata.name`
- [RFC 7766: DNS Transport over TCP](https://www.rfc-editor.org/rfc/rfc7766) — why TCP 53 matters too
- [Certified Kubernetes Administrator (CKA)](https://training.linuxfoundation.org/certification/certified-kubernetes-administrator-cka/) — domains and competencies
- [K3s networking services](https://docs.k3s.io/networking/networking-services), [k3s CoreDNS manifest](https://github.com/k3s-io/k3s/blob/master/manifests/coredns.yaml), [K3s Cluster Access](https://docs.k3s.io/cluster-access) — embedded policy controller, CoreDNS labels and ports, the admin kubeconfig
- [Red Hat ACS issue ROX-25007](https://issues.redhat.com/browse/ROX-25007) — OpenShift DNS pods listen on 5353
