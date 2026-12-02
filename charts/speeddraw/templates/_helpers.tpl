{{- define "speeddraw.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "speeddraw.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{- define "speeddraw.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "speeddraw.labels" -}}
helm.sh/chart: {{ include "speeddraw.chart" . }}
app.kubernetes.io/name: {{ include "speeddraw.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/part-of: speeddraw
{{- end }}

{{/* Selector labels for a component. Usage: include "speeddraw.selectorLabels" (list . "router") */}}
{{- define "speeddraw.selectorLabels" -}}
{{- $ := index . 0 -}}
app.kubernetes.io/name: {{ include "speeddraw.name" $ }}
app.kubernetes.io/instance: {{ $.Release.Name }}
app.kubernetes.io/component: {{ index . 1 }}
{{- end }}

{{/*
Lobby pod labels. `app=speeddraw-lobby` is hard-coded in speeddraw/kube.py
(LOBBY_APP_LABEL), so it is not templated off the release name.
*/}}
{{- define "speeddraw.lobbySelectorLabels" -}}
app: speeddraw-lobby
{{ include "speeddraw.selectorLabels" (list . "lobby") }}
{{- end }}

{{- define "speeddraw.lobbySelector" -}}
app=speeddraw-lobby,app.kubernetes.io/instance={{ .Release.Name }}
{{- end }}

{{/*
Standby ReplicaSet name carries a hash of everything that shapes the lobby pod.
ReplicaSets don't roll pods on template change, so each upgrade that changes the
pod creates a new ReplicaSet and Helm deletes the old one (taking only its idle
standby pods with it; claimed pods were already orphaned by the relabel).
*/}}
{{- define "speeddraw.standbyName" -}}
{{- $inputs := dict "image" .Values.image "lobby" (omit .Values.lobby "standbyReplicas") "commonEnv" .Values.commonEnv "secret" .Values.secret "psc" .Values.podSecurityContext "sc" .Values.securityContext "pullSecrets" .Values.imagePullSecrets -}}
{{- printf "%s-standby-%s" (include "speeddraw.fullname" . | trunc 45 | trimSuffix "-") (toJson $inputs | sha256sum | trunc 8) }}
{{- end }}


{{- define "speeddraw.image" -}}
{{- printf "%s:%s" .Values.image.repository (default .Chart.AppVersion .Values.image.tag) }}
{{- end }}

{{- define "speeddraw.serviceAccountName" -}}
{{- printf "%s-%s" (include "speeddraw.fullname" (index . 0)) (index . 1) | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/* Env shared by every component. */}}
{{- define "speeddraw.commonEnv" -}}
- name: POD_NAMESPACE
  valueFrom:
    fieldRef:
      fieldPath: metadata.namespace
- name: POD_NAME
  valueFrom:
    fieldRef:
      fieldPath: metadata.name
- name: LOBBY_POD_PORT
  value: {{ .Values.lobby.port | quote }}
{{- with .Values.commonEnv }}
{{ toYaml . }}
{{- end }}
{{- end }}

{{- define "speeddraw.secretEnv" -}}
- name: SPEEDDRAW_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ .Values.secret.name }}
      key: {{ .Values.secret.key }}
{{- end }}

{{/* Container fields shared by every component. Usage: include "speeddraw.container" (list . .Values.router "router" "<extra env yaml>") */}}
{{- define "speeddraw.container" -}}
{{- $ := index . 0 -}}
{{- $c := index . 1 -}}
- name: {{ index . 2 }}
  image: {{ include "speeddraw.image" $ }}
  imagePullPolicy: {{ $.Values.image.pullPolicy }}
  {{- with $c.command }}
  command: {{ toYaml . | nindent 4 }}
  {{- end }}
  {{- with $c.args }}
  args: {{ toYaml . | nindent 4 }}
  {{- end }}
  ports:
    - name: http
      containerPort: {{ $c.port }}
      protocol: TCP
  env:
    - name: PORT
      value: {{ $c.port | quote }}
    {{- include "speeddraw.commonEnv" $ | nindent 4 }}
    {{- with (index . 3) }}
    {{- . | nindent 4 }}
    {{- end }}
    {{- with $c.env }}
    {{- toYaml . | nindent 4 }}
    {{- end }}
  {{- with $c.readinessProbe }}
  readinessProbe: {{ toYaml . | nindent 4 }}
  {{- end }}
  {{- with $c.livenessProbe }}
  livenessProbe: {{ toYaml . | nindent 4 }}
  {{- end }}
  resources: {{ toYaml $c.resources | nindent 4 }}
  securityContext: {{ toYaml $.Values.securityContext | nindent 4 }}
  volumeMounts:
    - name: tmp
      mountPath: /tmp
{{- end }}

{{/* Pod-level scheduling + security fields. Usage: include "speeddraw.podCommon" (list . .Values.router) */}}
{{- define "speeddraw.podCommon" -}}
{{- $ := index . 0 -}}
{{- $c := index . 1 -}}
{{- with $.Values.imagePullSecrets }}
imagePullSecrets: {{ toYaml . | nindent 2 }}
{{- end }}
securityContext: {{ toYaml $.Values.podSecurityContext | nindent 2 }}
{{- with $c.nodeSelector }}
nodeSelector: {{ toYaml . | nindent 2 }}
{{- end }}
{{- with $c.tolerations }}
tolerations: {{ toYaml . | nindent 2 }}
{{- end }}
{{- with $c.affinity }}
affinity: {{ toYaml . | nindent 2 }}
{{- end }}
{{- with $c.topologySpreadConstraints }}
topologySpreadConstraints: {{ toYaml . | nindent 2 }}
{{- end }}
volumes:
  - name: tmp
    emptyDir: {}
{{- end }}
