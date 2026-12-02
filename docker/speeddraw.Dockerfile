# SpeedDraw image: one image, three entrypoints (speeddraw-lobby / -router / -manager);
# the Helm chart (charts/speeddraw) picks the command per component.
# Build from the repo root: docker build -f docker/speeddraw.Dockerfile .
FROM python:3.13-slim AS build
WORKDIR /src
COPY pyproject.toml ./
COPY speeddraw ./speeddraw
RUN pip install --no-cache-dir --prefix=/install .

FROM python:3.13-slim
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
COPY --from=build /install /usr/local
RUN useradd --uid 10001 --user-group --no-create-home --shell /usr/sbin/nologin speeddraw
USER 10001
EXPOSE 8080
CMD ["speeddraw-lobby"]
