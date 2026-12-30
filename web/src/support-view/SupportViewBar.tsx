'use client';
// Дэмжлэгийн харах горимын зурвас (ADR-0030): хэнээр, хэдийг хүртэл (ажилтны цагаар, бусад цаг хэрэглэгчийнхээр). Нуух боломжгүй.
import { LogoutForm } from '@/shell/LogoutForm';
import { useSupportView } from '@/shell/modules-store';
import { browserZone, dateTime } from '@/ui/zone';

export function SupportViewBar({ email }: { email: string }) {
  const view = useSupportView();
  if (!view) return null;
  return (
    <section className="news-bar" aria-label="Дэмжлэгийн харах горим">
      <div className="news-bar__item is-work">
        <p>
          <b>Дэмжлэгийн харах горим</b>
          <span>
            {email}. Засах, файл татах, чат унших боломжгүй.{' '}
            <span className="nm-num">{dateTime(Date.parse(view.expires_at), browserZone()).slice(11, 16)}</span> хүртэл
          </span>
        </p>
        <LogoutForm>
          <button type="submit" className="nm-btn nm-btn--secondary nm-btn--sm">
            Дуусгах
          </button>
        </LogoutForm>
      </div>
    </section>
  );
}
