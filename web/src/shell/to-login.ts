/** Нэвтрэх хуудас руу (одоогийн хуудсанд буцна). */
export function toLogin(): void {
  // /auth/login нь Keycloak руу 302 хийдэг route handler — client navigation биш, бүтэн шилжилт хэрэгтэй.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.assign(`/auth/login?to=${encodeURIComponent(window.location.pathname + window.location.search)}`);
}
