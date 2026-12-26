# Deploying Soulseeker

Soulseeker runs in the `soulseeker` namespace of the same DigitalOcean cluster as
Rankwarden. It uses two Helm releases, deployed in this order by `scripts/deploy.sh`:

| Release | Chart | What |
| --- | --- | --- |
| `redis` | `helm/redis` | One Redis 8.10.2 node, append-only file on a 1 GiB volume, password from `redis-auth`; only pods labelled `soulseeker.io/redis-client` may connect |
| `soulseeker` | `helm/soulseeker` | 2–6 replicas under a HorizontalPodAutoscaler (70 % CPU), rolling update, PodDisruptionBudget, HTTPRoute on the cluster Gateway, NetworkPolicy admitting only the gateway namespace and Farseer's (its server renderer) |

## Before the first deploy

1. **Rankwarden is deployed**, and its `create-secrets.sh` has created
   `mongodb-auth` with `backend-password` in the `rankwarden` namespace. Rankwarden's
   NetworkPolicies admit the `soulseeker` namespace to its sync endpoints and its
   MongoDB: `networkPolicy.allowedNamespaces` in its `rankwarden` chart and
   `allowedNamespaces` in its `mongodb` chart must list `soulseeker`. Without it,
   readiness fails on MongoDB and every sync times out.
2. **Soulseeker's own upstream credentials exist**:
   - a separate Blizzard API client at develop.battle.net, with
     `https://api.rankwarden.gg/auth/bnet/callback` (`BNET_REDIRECT_URI`) among its
     redirect URLs, or Log in with Battle.net fails with Blizzard's redirect error;
   - a separate Raider.io API key;
   - an application at dev.twitch.tv (client id and secret), for the live streams widget.

   Never reuse Rankwarden's: the point is that the two do not share a quota.
3. **The Gateway exists**: Rankwarden's `deploy/scripts/install-gateway.sh` installs Envoy
   Gateway and the Gateway `public` in namespace `gateway` (listener `https`), which
   `httpRoute.parentRefs` and `networkPolicy.allowedNamespaces` already name. See "Public
   entry" in Rankwarden's `deploy/README.md`. Visitors come through Cloudflare, so the
   client address is two hops back in `X-Forwarded-For`: `TRUST_PROXY_HOPS=2` in
   `env/production.env`. Check it after the first deploy (see "Checking it" below).
4. Check `env/production.env`: `OIDC_ISSUER`, `OIDC_API_RESOURCE` and `CORS_ORIGINS`
   must match the real hostnames.
5. **metrics-server runs** in the cluster, for the HPA. DigitalOcean Kubernetes does not
   ship it; Rankwarden's `provision-digitalocean.sh` installs it.
   Without it the HPA shows `cpu: <unknown>` and holds `minReplicas`; nothing breaks,
   but nothing scales either.

## Scaling

`autoscaling` in `values.yaml`: 2 to 6 replicas, on 70 % of the 100m CPU request. It
scales out by up to 2 pods a minute once CPU has stayed above target for
`autoscaling.scaleUpStabilizationSeconds` (120), and in by 1 pod a minute only after 5
minutes below target. The scale-up window keeps a starting pod's CPU spike from scaling
out on its own. Replicas are interchangeable because every piece of shared state (budgets, rate
limits, OAuth grants, cache) is in Redis. With autoscaling on, the Deployment carries no
`replicas`, so a release never resets the HPA's count; `autoscaling.enabled=false` falls
back to a fixed `replicas`. The PodDisruptionBudget (`minAvailable: 1`) applies whenever
at least two replicas run. Redis stays one node: a second would be a separate Redis, and
the budgets would be counted twice.

## Secrets

`scripts/create-secrets.sh` creates them all from environment variables, and is
idempotent:

| Secret | Keys | Source |
| --- | --- | --- |
| `redis-auth` | `password` | generated once, then kept |
| `soulseeker-app` | `BLIZZARD_CLIENT_ID`, `BLIZZARD_CLIENT_SECRET`, `RAIDER_IO_API_KEY` | environment |
| | `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET` | environment (Soulseeker's app at dev.twitch.tv) |
| | `MONGODB_URI` | built from Rankwarden's `backend-password` (read-only user) |
| | `REDIS_URL` | built from `redis-auth` |
| | `OIDC_JWKS`, `OIDC_COOKIE_KEYS` | generated once, then kept |
| | `ADMIN_API_KEY` | for `POST /admin/hidden`: from the environment, else kept, else generated once |
| | `ACCOUNT_LINK_SECRET` | derives the opaque account ids stored in Rankwarden: from the environment, else kept, else generated once. Never replace it |
| | `TURNSTILE_SECRET` | environment, optional |
| | `RENDERER_CLIENT_SECRET` | Farseer's server renderer (SSR) client secret: from the environment, else kept, else generated once. Farseer's own Secret holds the same value |
| `ghcr` | `.dockerconfigjson` | `GHCR_USERNAME`, `GHCR_TOKEN` |

Replacing `OIDC_JWKS` logs every visitor out once their access token expires. To
rotate the key without that, see `scripts/generate-oidc-keys.mjs`.

### Farseer's server renderer

Farseer renders pages on its own server (SSR) and reads this API there with its own
confidential client: `RENDERER_CLIENT_ID` (`farseer-renderer`, in `env/production.env`) and
`RENDERER_CLIENT_SECRET` (in `soulseeker-app`). Production configuration requires both
together, so run `create-secrets.sh` before the first deploy that carries
`RENDERER_CLIENT_ID`, or the pods refuse to start.

Farseer needs the same pair in its own Secret. Copy the secret across without printing it:

```bash
kubectl -n soulseeker get secret soulseeker-app -o jsonpath='{.data.RENDERER_CLIENT_SECRET}' \
  | base64 -d \
  | kubectl -n farseer create secret generic farseer-renderer \
      --from-literal=RENDERER_CLIENT_ID=farseer-renderer --from-file=RENDERER_CLIENT_SECRET=/dev/stdin \
      --dry-run=client -o yaml | kubectl apply -f -
```

The Secret's name on Farseer's side is whatever its chart reads; `farseer-renderer` here is
an example. Farseer calls the in-cluster service
(`http://soulseeker.soulseeker.svc.cluster.local:3001`), which the NetworkPolicy opens to the
`farseer` namespace.

## Deploy

```bash
git tag v0.1.0 && git push origin v0.1.0     # release.yml publishes the image
# then run the Deploy workflow with image_tag=v0.1.0, or by hand:
BLIZZARD_CLIENT_ID=… BLIZZARD_CLIENT_SECRET=… RAIDER_IO_API_KEY=… \
  TWITCH_CLIENT_ID=… TWITCH_CLIENT_SECRET=… \
  bash deploy/scripts/create-secrets.sh
bash deploy/scripts/deploy.sh v0.1.0
```

## Checking it

```bash
kubectl -n soulseeker port-forward deploy/soulseeker 3001:3001
curl localhost:3001/health/ready     # 200 ok/degraded; 503 = MongoDB or Redis unreachable
```

Through the public entry, a request from your own machine must be counted under your own
address, not Cloudflare's: with `LOG_LEVEL=debug` for a moment, or by hitting the per-IP
limit from two networks. If it is Cloudflare's, `TRUST_PROXY_HOPS` is one too low.

Logs reach Grafana through Rankwarden's log collector, which follows every namespace
(`{namespace="soulseeker", app="soulseeker"}`).

## Trying it locally

Any local cluster with Rankwarden deployed in it works. Build the image, load it into the
cluster, and override what is DigitalOcean- or Gateway-specific:

```bash
npm run docker:build                                   # soulseeker:local
kind load docker-image soulseeker:local --name <cluster>
BLIZZARD_CLIENT_ID=… BLIZZARD_CLIENT_SECRET=… RAIDER_IO_API_KEY=… TWITCH_CLIENT_ID=… TWITCH_CLIENT_SECRET=…   bash deploy/scripts/create-secrets.sh
REDIS_HELM_ARGS="--set storage.className=standard" SOULSEEKER_HELM_ARGS="--set image.repository=soulseeker --set imagePullSecrets=null --set httpRoute.enabled=false"   bash deploy/scripts/deploy.sh local
```

`httpRoute.enabled=false` is needed where the Gateway API is not installed. A port-forward
reaches the pods all the same: it does not pass through the NetworkPolicy.

## What has been verified, and what has not

Verified on a local kind cluster next to Rankwarden's own prod-like deploy, with these
charts and scripts unchanged (2026-11-16), in the namespace then called `backend`, now
`soulseeker`:

- `create-secrets.sh`: it creates the namespace, `redis-auth` and `soulseeker-app`, building
  `MONGODB_URI` from Rankwarden's `backend-password`. Re-run, it keeps the Redis
  password and the OAuth keys, with byte-identical fingerprints.
- `deploy.sh`: Redis ready on a PVC, then both Soulseeker replicas ready. Readiness passes
  only with MongoDB and Redis reachable. An unchanged re-run leaves the pods running.
- The production configuration: `env/production.env` passes `config-check`, and the
  ConfigMap renders from it.
- MongoDB through `mongodb.rankwarden.svc.cluster.local` as the read-only
  `rankwarden_backend`: leaderboards, raids and Mythic+ seasons read real data.
- Redis through `redis.<namespace>.svc.cluster.local`, with its password: OAuth grants,
  budgets and cache.
- OAuth with the production issuer and origin: the anonymous grant issues tokens the API
  accepts.
- Syncs to Rankwarden through `rankwarden.rankwarden.svc.cluster.local:3000`. A PvP
  character page's inline `POST /characters/sync` showed in Rankwarden's log as "2
  brackets, 2 rating rows written". A PvE page's `POST /mplus/characters/sync` showed as
  "8 run(s) in … fully covered". Readiness reports both endpoints `ok`.
- Every NetworkPolicy, both ways:
  - Rankwarden's API and MongoDB are open from Soulseeker's namespace and refused from other
    namespaces.
  - Redis is open only to labelled pods in Soulseeker's namespace.
  - Soulseeker is refused to everything but the gateway namespace.
- The HPA and PDB are created: the HPA at 2/6 replicas, the PDB allowing 1 disruption.

Re-checked on 2026-12-21, after LFG, the server renderer client and guild logos were added:

- The image builds (`npm run docker:build`). `sharp` loads its Alpine (musl) build inside it and
  converts an image to WebP, running as user 1000 on a read-only root filesystem, as the pod does.
- `config-check` passes inside the image with `env/production.env`, and refuses to start
  without `RENDERER_CLIENT_SECRET`.
- Both charts pass `helm lint` and render (Helm 3). The ConfigMap carries the new settings, and
  the render fails if `ADMIN_API_KEY` or `RENDERER_CLIENT_SECRET` is put in the env file.
- Rankwarden's `rankwarden` and `mongodb` charts admit `soulseeker`. Farseer's chart calls
  `soulseeker.soulseeker.svc.cluster.local:3001` from the `farseer` namespace, which this
  chart admits. Its public hostname, `rankwarden.gg`, matches `CORS_ORIGINS` and
  `OIDC_REDIRECT_URIS`.

Nothing was deployed to a cluster for this re-check.

Not verified:

- **Scaling itself.** The local cluster had no metrics-server, so the HPA was created but
  never had a metric to act on.
- The Gateway and HTTPRoute (no Gateway API locally).
- Anything DigitalOcean-specific: `do-block-storage`, pulling from GHCR with the `ghcr`
  secret.
- The GitHub workflows, which have never run.
