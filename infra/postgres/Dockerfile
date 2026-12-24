# PostgreSQL + pgBackRest (docs/06). Local compose-той ижил суурь image; нэмэлт нь зөвхөн нөөцлөлтийн хэрэгсэл.
# archive_command нь сангийн процессын дотор ажилладаг тул pgBackRest заавал энэ image-д байна.
FROM postgis/postgis:17-3.6@sha256:1ac10b2551ba84ae05db8e7da477afcd0a3fede99bcb7705da2ee157390cb095 AS postgres
# PGDG нь хуучин хувилбарыг үндсэн сангаасаа хасдаг: бэхэлсэн хувилбарыг архиваас нь олно (түлхүүр ижил).
RUN echo "deb [signed-by=/usr/local/share/keyrings/postgres.gpg.asc] https://apt-archive.postgresql.org/pub/repos/apt trixie-pgdg-archive main" \
      > /etc/apt/sources.list.d/pgdg-archive.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends pgbackrest=2.60.2-1.pgdg13+1 ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && install -d -o postgres -g postgres -m 750 /var/lib/pgbackrest /var/log/pgbackrest /var/spool/pgbackrest

# Нөөцлөгч (infra/backup/scheduler.sh): сангийн серверт зэрэгцээ ажиллана — pgBackRest PGDATA-г шууд уншдаг.
FROM postgres AS backup
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl jq \
 && rm -rf /var/lib/apt/lists/* \
 && install -d -o postgres -g postgres -m 750 /state /metrics
COPY --from=rclone/rclone:1.76.1@sha256:62dae32d3bf7a5d665b6bdb184ae8a154f94a4ef3481de0172d9f25768166134 /usr/local/bin/rclone /usr/local/bin/rclone
COPY backup/ /backup/
COPY backup/pgbackrest.conf /etc/pgbackrest/pgbackrest.conf
USER postgres
ENTRYPOINT ["/backup/scheduler.sh"]
