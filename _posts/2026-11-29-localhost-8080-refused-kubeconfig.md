---
layout: post
title: "\"The connection to the server localhost:8080 was refused\": your cluster is fine, your kubeconfig isn't"
date: 2026-11-29
categories: [kubernetes]
tags: [kubernetes, kubectl, kubeconfig, k3s, kubeadm, troubleshooting, security, cka]
description: "Why kubectl falls back to localhost:8080, how it really finds its kubeconfig, why the admin kubeconfig on a control plane is a security decision, and why the right file can still point at the wrong cluster."
published: true
episode: "XMAS26 1/5"
youtube_id: "en_-NjRcRco"
---

> **Companion post to the kube tl;dr short "XMAS26 1/5 — Santa can't reach his own cluster".**
> The short gives you the 60-second version. This post adds the context — and a k3s lab to try it.

## TL;DR

- `localhost:8080` in an error message means kubectl **found no usable kubeconfig at all** and fell back to a hard-coded default. Nothing on your cluster listens there.
- kubectl looks in this order: `--kubeconfig` flag → `KUBECONFIG` variable (a merged list of files) → `$HOME/.kube/config`.
- The kubeconfig your installer writes on the control plane is an **admin credential**. Use it as root on the node, don't copy it around.
- Having a kubeconfig is only half the job: its **current context** decides which cluster you talk to. Check it before you change anything.

---

## The problem

You log into a control-plane node, run your first command and get this:

```console
# kubectl get pods -n reindeer
E1126 14:49:24.869314    3995 memcache.go:381] "Couldn't get current server API group list" err="Get \"http://localhost:8080/api?timeout=32s\": dial tcp [::1]:8080: connect: connection refused"
...
The connection to the server localhost:8080 was refused - did you specify the right host or port?
```

(Real output from the short's terminal; recent kubectl versions print a few discovery errors before the final line.)

The API server is up. The node is fine. kubectl simply has no idea where the API server is.

## Where localhost:8080 comes from

kubectl builds its connection settings with the `clientcmd` package from client-go. When no kubeconfig provides a server, it falls back to a default that is still in the code today: the server from the `KUBERNETES_MASTER` environment variable, or else `http://localhost:8080` — both marked `DEPRECATED` in the source ([client-go `client_config.go`](https://github.com/kubernetes/client-go/blob/master/tools/clientcmd/client_config.go)).

That default is a fossil. Early kube-apiservers served an unauthenticated HTTP "localhost port", by default 8080 ([v0.19 API access docs, mirrored](https://github.com/elipapa/kubernetes/blob/release-0.19/docs/accessing_the_api.md)). That insecure port was deprecated in v1.10 and its serving code removed in v1.20; the flags `--insecure-port`, `--port`, `--address` and `--insecure-bind-address` disappeared completely in v1.24 ([PR #95856](https://github.com/kubernetes/kubernetes/pull/95856), [v1.24 changelog](https://github.com/kubernetes/kubernetes/blob/master/CHANGELOG/CHANGELOG-1.24.md)). Today's API servers only serve over TLS on their secure port (6443 with kubeadm and k3s).

So read the message as: *"I found no kubeconfig, so I tried the 2015 default, and nobody answered."* There is a long-standing kubectl issue about making exactly this behavior friendlier ([kubernetes/kubectl#1340](https://github.com/kubernetes/kubectl/issues/1340)).

## How kubectl finds its kubeconfig

The rules are short and worth knowing by heart ([Organizing Cluster Access Using kubeconfig Files](https://kubernetes.io/docs/concepts/configuration/organize-cluster-access-kubeconfig/)):

1. If `--kubeconfig` is set, kubectl uses **only that file**. No merging.
2. Otherwise, if `KUBECONFIG` is set, it is a **list** of files (`:` on Linux/macOS, `;` on Windows). kubectl merges them; the **first** file that sets a value wins, including `current-context`.
3. Otherwise, it uses `$HOME/.kube/config`.

Then it picks the context: the `--context` flag if given, else `current-context` from the (merged) config.

Two consequences you'll meet in practice:

- **Root has a different `$HOME`.** After `sudo -i` (and with plain `sudo` on many distributions) kubectl looks in root's home, so a `~/.kube/config` in your user's home is invisible — and the other way round.
- **Installers don't always use the default path.** kubeadm writes `/etc/kubernetes/admin.conf`, k3s writes `/etc/rancher/k3s/k3s.yaml`. An upstream kubectl won't look there unless you tell it to ([k3s Cluster Access](https://docs.k3s.io/cluster-access)).

Quick diagnosis:

```bash
echo "KUBECONFIG=${KUBECONFIG:-<not set>}"  # a file list, if any
ls -l ~/.kube/config                        # the default file
kubectl config view                         # the merged result; empty = nothing found
```

## The fix — and why it is a security decision

The quick fix is to point kubectl at the installer's kubeconfig. Before you do: that file is not "a config file", it is the **most powerful credential of the cluster**.

| Installer | File | Identity |
| --- | --- | --- |
| kubeadm | `/etc/kubernetes/admin.conf` | group bound to `cluster-admin` ([kubeadm docs](https://kubernetes.io/docs/setup/production-environment/tools/kubeadm/create-cluster-kubeadm/)) |
| kubeadm | `/etc/kubernetes/super-admin.conf` | `system:masters` — bypasses authorization (RBAC) entirely; break-glass only |
| k3s | `/etc/rancher/k3s/k3s.yaml` | `system:admin` in `system:masters`, unrestricted ([k3s Cluster Access](https://docs.k3s.io/cluster-access)) |

The kubeadm docs say not to share either file and to move `super-admin.conf` to a safe place; for normal users they recommend a separate credential, e.g. `kubeadm kubeconfig user --client-name <name>` ([kubeadm docs](https://kubernetes.io/docs/setup/production-environment/tools/kubeadm/create-cluster-kubeadm/)). For k3s it's even blunter: revoking the credentials baked into the admin kubeconfig requires rotating the whole cluster CA ([K3s v1.37 release blog](https://docs.k3s.io/blog/2026/09/10/K3s-1.37-release)).

So keep it where it is and use it only as root, on the node, for the task at hand:

```bash
sudo -i
export KUBECONFIG=/etc/kubernetes/admin.conf   # k3s: /etc/rancher/k3s/k3s.yaml
kubectl get nodes
```

What you should **not** do: copy it into home directories, CI variables, shared drives or chat messages. Day-to-day access belongs to personal credentials with RBAC. And the reverse also holds: only use kubeconfig files from sources you trust — a crafted kubeconfig can lead to code execution or file exposure ([kubeconfig docs](https://kubernetes.io/docs/concepts/configuration/organize-cluster-access-kubeconfig/)).

## Right file, wrong cluster

This is the part the short spends its second half on. After exporting `KUBECONFIG`, the error is gone — but look at the prompt:

```console
[sleigh-staging]
# kubectl config get-contexts -o name
sleigh-prod
sleigh-staging

[sleigh-staging]
# kubectl config use-context sleigh-prod
Switched to context "sleigh-prod".

[sleigh-prod]
# kubectl get pods -n reindeer
NAME                           READY   STATUS    RESTARTS   AGE
sleigh-bells-65b68db49-7jnq8   1/1     Running   0          18m
sleigh-bells-65b68db49-qrm7d   1/1     Running   0          18m
```

A context is a triple of **cluster, user and namespace** ([Configure Access to Multiple Clusters](https://kubernetes.io/docs/tasks/access-application-cluster/configure-access-multiple-clusters/)). One kubeconfig can hold many, and `current-context` decides which one every command uses. The handful of commands you need ([kubectl quick reference](https://kubernetes.io/docs/reference/kubectl/quick-reference/)):

```bash
kubectl config get-contexts                        # list contexts, * marks the current one
kubectl config current-context                     # just the name
kubectl config use-context sleigh-prod             # switch
kubectl config view --minify                       # only what the current context uses
kubectl config set-context --current --namespace=reindeer   # pin a namespace to this context
```

The cheapest safety net is to **put the context into your prompt**. That's what the terminal in every XMAS26 short does:

```bash
export PS1='\n[$(kubectl config current-context 2>/dev/null || echo no context)]\n\$ '
```

## Telling the connection errors apart

| You see | It means | Look at |
| --- | --- | --- |
| `localhost:8080 … refused` | no kubeconfig found | `KUBECONFIG`, `~/.kube/config`, `sudo` |
| `dial tcp <server-ip>:<port>: i/o timeout` | kubeconfig found, server unreachable | network/VPN, server address in the context ([Troubleshooting kubectl](https://kubernetes.io/docs/tasks/debug/debug-cluster/troubleshoot-kubectl/)) |
| `Unauthorized` / `Forbidden` | server reached, identity rejected or not allowed | user in the context, token/cert, RBAC |
| commands work, but on the wrong objects | wrong context or namespace | `kubectl config current-context` |

The last row is the dangerous one, because nothing fails.

## The CKA habit

Exam environments hand you many clusters, so "where am I?" is the first question of every task. Older versions of the CKA/CKAD put a `kubectl config use-context …` command at the top of each task. The current environment instead names a designated host per task that you `ssh` into, and you `exit` back to the base system afterwards ([Important Instructions: CKA and CKAD](https://docs.linuxfoundation.org/tc-docs/certification/tips-cka-and-ckad)). The habit is the same: first confirm you are on the right machine and cluster, then work. Perfect YAML on the wrong cluster scores zero.

## Try it yourself (k3s)

The lab scripts are in [kubetldr-labs/xmas26-01-kubeconfig](https://github.com/zahlenhelfer/kubetldr-labs/tree/main/xmas26-01-kubeconfig). You need a Linux machine or VM, `sudo`, and **kubectl installed before k3s** ([Install kubectl on Linux](https://kubernetes.io/docs/tasks/tools/install-kubectl-linux/)): the k3s installer only adds its own `kubectl` symlink if none exists yet ([k3s environment variables](https://docs.k3s.io/reference/env-variables)), and the upstream kubectl doesn't know where k3s keeps its kubeconfig.

```bash
git clone https://github.com/zahlenhelfer/kubetldr-labs.git
cd kubetldr-labs/xmas26-01-kubeconfig
./k3s-setup.sh                      # k3s, a reindeer workload, and a staging kubeconfig that points nowhere
kubectl get pods -n reindeer        # The connection to the server localhost:8080 was refused
```

Then fix it as root — task, hints and solution are in the lab's README — check with `./k3s-verify.sh` and remove everything with `./k3s-cleanup.sh`. Prefer kind? The same folder has the kind-based lab the short was recorded with.

## Sources

- [Organizing Cluster Access Using kubeconfig Files](https://kubernetes.io/docs/concepts/configuration/organize-cluster-access-kubeconfig/) — loading order, merge rules, context selection, trusted sources
- [Configure Access to Multiple Clusters](https://kubernetes.io/docs/tasks/access-application-cluster/configure-access-multiple-clusters/) — contexts, `use-context`, `view --minify`, `KUBECONFIG` lists
- [kubectl Quick Reference](https://kubernetes.io/docs/reference/kubectl/quick-reference/) — context and configuration commands
- [Troubleshooting kubectl](https://kubernetes.io/docs/tasks/debug/debug-cluster/troubleshoot-kubectl/) — connectivity checks
- [Creating a cluster with kubeadm](https://kubernetes.io/docs/setup/production-environment/tools/kubeadm/create-cluster-kubeadm/) — `admin.conf`, `super-admin.conf`, per-user credentials
- [Install and Set Up kubectl on Linux](https://kubernetes.io/docs/tasks/tools/install-kubectl-linux/) — installation
- [K3s Cluster Access](https://docs.k3s.io/cluster-access), [K3s Quick Start](https://docs.k3s.io/quick-start), [K3s environment variables](https://docs.k3s.io/reference/env-variables) — kubeconfig location and identity, installer, `INSTALL_K3S_SYMLINK`
- [K3s v1.37 release blog](https://docs.k3s.io/blog/2026/09/10/K3s-1.37-release) — revoking the admin kubeconfig needs a CA rotation
- [client-go `tools/clientcmd/client_config.go`](https://github.com/kubernetes/client-go/blob/master/tools/clientcmd/client_config.go) — the `http://localhost:8080` default
- [kubernetes/kubectl#1340](https://github.com/kubernetes/kubectl/issues/1340) — the open issue about this default
- [kubernetes/kubernetes PR #95856](https://github.com/kubernetes/kubernetes/pull/95856) and the [v1.24 changelog](https://github.com/kubernetes/kubernetes/blob/master/CHANGELOG/CHANGELOG-1.24.md) — removal of the insecure port and its flags
- [Important Instructions: CKA and CKAD](https://docs.linuxfoundation.org/tc-docs/certification/tips-cka-and-ckad) — current exam environment
