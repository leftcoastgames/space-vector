FROM nginx:alpine
# We still copy it in during build so the image is self-contained,
# but the docker-compose volume will override it at runtime.
COPY index.html motd.txt /usr/share/nginx/html/
