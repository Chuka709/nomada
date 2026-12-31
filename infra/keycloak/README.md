# Keycloak: нэвтрэх хуудас

`themes/nomada` нь Keycloak-ийн албан ёсны `keycloak.v2` загвар дээр зөвхөн дараахыг нэмнэ. Template (`*.ftl`) хуулахгүй тул Keycloak шинэчлэхэд эвдрэх нь бага.

| Файл | Үүрэг |
|---|---|
| `login/resources/css/nomada.css` | Өнгө (`web/src/styles/tokens.css`-тэй ижил), байрлал, өдөр/шөнө, утас |
| `login/messages/messages_mn.properties` | Монгол орчуулга. Keycloak-д монгол хэл байхгүй. Энд байхгүй түлхүүр англиар гарна |
| `login/footer.ftl` | Тусламжийн мөр (Keycloak-ийн зориулалтын өргөтгөх цэг) |
| `login/resources/img/globe-*.svg` | Бөмбөрцөг. Гараар засахгүй, доорх хэрэгслээр үүсгэнэ |

## Жолоочийн загвар

`themes/nomada-driver` нь `nomada`-г өвлөж, жолоочийн realm-д (`nomada-drivers`, ADR-0022) утас, PIN гэсэн бичвэр, тоон гар нэмнэ. `themes/nomada-installer` нь
түүнийг өвлөж, суурилуулагчийн realm-д (`nomada-installers`, ADR-0023) тусламжийн бичвэрийг солино.

## Бөмбөрцгийг дахин үүсгэх

[world-atlas 2.0.2](https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-50m.json) (Natural Earth, public domain) файлыг татаад:

```bash
python3 infra/keycloak/tools/globe_svg.py countries-50m.json infra/keycloak/themes/nomada/login/resources/img
```

Чиглэл, боомт, хот нь скрипт дотор уртраг, өргөргөөр бичигдсэн.

## И-мэйлийн загвар

`themes/nomada/email` нь урилга (`executeActions.ftl`), нууц үг сэргээх (`password-reset.ftl`) и-мэйл. Байгууллагын нэрийг хэрэглэгчийн
`organization` attribute-аас авна; API урихдаа тавина. Realm-д `emailTheme=nomada`, SMTP тохируулна.

## Хэрэглэгч урих (M09)

- `nomada-provisioner` service account: `manage-users`, `view-users`, `query-users`. Нууц нь зөвхөн API, админ API-д.
- «Нууц үгээ мартсан» урсгал (`nomada reset password`) нь баталгаажуулах аппыг **солихгүй**, дууссаны дараа дахин нэвтрүүлнэ:
  и-мэйлд нэвтэрсэн хүн хоёр дахь шатыг давж чадахгүй.
- `delete_credential` үйлдэл унтраалттай: хэрэглэгч аппаа өөрөө салгахгүй, байгууллагын админ салгана.

## Манай ажилтны хоёр шатлалт (ADR-0038)

- `nomada-staff` realm-ийн `browserFlow` = `nomada staff browser`: нууц үгийн дараа код **заавал**. Апп холбоогүй хүн тэр дор нь холбож байж орно.
- OTP нь `HmacSHA1`: Google Authenticator зэрэг олон апп SHA-256-г үл тоож, буруу код гаргадаг.
- Аль хэдийн үүссэн local realm-д: `infra/local/keycloak/enable-staff-mfa.sh` (дахин ажиллуулж болно). SHA-256-аар холбосон апп хэвээр ажиллана.
- `nomada staff dev cli` урсгал, `gps-admin-dev-cli` client зөвхөн local-д. Production realm-д **үүсгэхгүй**.

## Нэвтэрсэн хэвээр байх хугацаа

- `gps` (харилцагчийн вэб): **14 хоног** (`ssoSessionIdleTimeout`, `ssoSessionMaxLifespan` = 1209600). 30 минут нь утсанд хэт богино байсан. Вэбийн `STAFF.sessionTtlSec`-тэй ижил байна.
- Алдсан утсыг хэрэглэгч, админ нэвтрэлтийн түүхийн хуудаснаас гаргана.
- `nomada-staff` (манай ажилтан) 30 минут, дээд тал нь 8 цаг хэвээр. Жолооч, суурилуулагч 30/90 хоног.
- Импорт үүссэн realm-ийг өөрчилдөггүй: `home.sh up` хугацааг өөрөө тавина, local-д админ хуудсаар эсвэл `kcadm.sh update realms/gps`.

## Нэвтрэлтийн түүх (M09)

- `gps`, `nomada-drivers`, `nomada-installers` realm тус бүрд: `eventsEnabled=true`, `eventsExpiration=604800` (7 хоног), `enabledEventTypes=["LOGIN","LOGIN_ERROR"]`.
- `nomada-login-events` service account, realm бүрд өөр нууцтай: зөвхөн `view-events`. Нууц нь зөвхөн notify процесст
  (`LOGIN_EVENTS_CLIENT_SECRET`, `LOGIN_EVENTS_DRIVER_CLIENT_SECRET`, `LOGIN_EVENTS_INSTALLER_CLIENT_SECRET`).
- Аль хэдийн үүссэн local realm-д: `infra/local/keycloak/enable-login-events.sh` (дахин ажиллуулж болно).
- Notify долоо хоногоос удаан зогсвол тэр хоорондын түүх алдагдана: `notify_login_events_last_success_timestamp_seconds{realm="staff|driver|installer"}`.
- IP зөв гарахын тулд Keycloak урд талын proxy-гоос жинхэнэ хаягийг авах ёстой (`KC_PROXY_HEADERS`, `KC_PROXY_TRUSTED_ADDRESSES`).

## Realm-ийн тохиргоо

`loginTheme=nomada`, `internationalizationEnabled=true`, `supportedLocales=["mn"]`, `defaultLocale=mn`. `nomada-drivers`, `nomada-installers`: `supportedLocales=["mn","en","ru"]` (ADR-0034), апп `ui_locales` илгээнэ. `--import-realm` нь аль хэдийн үүссэн realm-ийг өөрчилдөггүй. Хуучин local санд Admin Console → Realm settings → Localization дээр гараар асаана.

Keycloak шинэчлэхдээ нэвтрэх, нэг удаагийн код, апп холбох, нууц үг солих, алдаа, гарах хуудсыг өдөр/шөнө, утсан дээр нүдээр шалгана.
