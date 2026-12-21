{{- define "abgeholt.fullname" -}}
{{- if contains .Chart.Name .Release.Name -}}{{ .Release.Name | trunc 63 | trimSuffix "-" }}{{- else -}}{{ printf "%s-%s" .Release.Name .Chart.Name | trunc 63 | trimSuffix "-" }}{{- end -}}
{{- end -}}

{{- define "abgeholt.labels" -}}
app.kubernetes.io/name: {{ .Chart.Name }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version }}
{{- end -}}

{{- define "abgeholt.selectorLabels" -}}
app.kubernetes.io/name: {{ .Chart.Name }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{/*
Image. With build.enabled the OpenShift image trigger owns the image field (resolved digest).
Then keep the value currently in the cluster, so Helm's server-side apply does not conflict with it.
*/}}
{{- define "abgeholt.image" -}}
{{- $repo := .Values.image.repository | default (printf "image-registry.openshift-image-registry.svc:5000/%s/%s" .Release.Namespace (include "abgeholt.fullname" .)) -}}
{{- $image := printf "%s:%s" $repo .Values.image.tag -}}
{{- if .Values.build.enabled -}}
{{- $dep := lookup "apps/v1" "Deployment" .Release.Namespace (include "abgeholt.fullname" .) -}}
{{- if $dep -}}
{{- range $dep.spec.template.spec.containers -}}
{{- if eq .name "abgeholt" -}}{{- $image = .image -}}{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{ $image }}
{{- end -}}

{{- define "abgeholt.host" -}}
{{- if and .Values.route.enabled .Values.route.host -}}{{ .Values.route.host }}{{- else if and .Values.ingress.enabled .Values.ingress.host -}}{{ .Values.ingress.host }}{{- end -}}
{{- end -}}
