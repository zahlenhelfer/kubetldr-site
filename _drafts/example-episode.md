---
title: "kubeconfig contexts: know where you are before you type"
description: "Why the first command in every CKA task should be a context check — and how kubeconfig merging actually works."
episode: "XMAS26 1/5"          # chip text, same as the end card
command: "kubectl config use-context"  # end-card episode name, max ~34 chars
youtube_id: "VIDEO_ID"         # the part after /shorts/
# image: /assets/img/episodes/xmas26-01.jpg  # local 16:9 thumbnail, also used as OG image (optional)
lab: xmas26-01-kubeconfig      # folder in kubetldr-labs
tags: [kubeconfig, cka]
---

Front-matter reference for an episode post. Files in `_drafts/` are never published;
move a post to `_posts/YYYY-MM-DD-slug.md` to schedule it (posts dated in the future
are skipped until a build runs on or after that date).

```console
$ kubectl config get-contexts
CURRENT   NAME            CLUSTER         AUTHINFO
*         kind-sleigh     kind-sleigh     kind-sleigh
```

```yaml
apiVersion: v1
kind: Config
current-context: kind-sleigh
```
