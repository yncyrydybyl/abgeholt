# Helm chart: abgeholt (OpenShift)

- Image: `Containerfile` in the repo root (Bun 1.4 + Playwright Chromium, runs with any UID, data in `/data`).
- Built inside OpenShift through the chart's BuildConfig. The ImageStream trigger rolls out every new image automatically.
- Abgeholt has no login of its own, so it listens only on `127.0.0.1` in the pod. Access goes only through the `oauth-proxy` sidecar (OpenShift login, `get services` in the namespace). `/api/mcp` is the exception: it checks the Abgeholt API token itself.
- `enableServiceLinks: false` is required, otherwise Kubernetes overwrites `ABGEHOLT_PORT` with `tcp://…`.

```sh
helm upgrade --install abgeholt deploy/helm/abgeholt -n abgeholt --create-namespace -f deploy/helm/abgeholt/values-astra.yaml
oc -n abgeholt start-build abgeholt --from-dir=. --follow     # build.source=binary
```

With `build.source=git`, the cluster builds `build.git.uri`@`build.git.ref` (that ref must contain the Containerfile and the `ABGEHOLT_ALLOWED_HOSTS` patch).
