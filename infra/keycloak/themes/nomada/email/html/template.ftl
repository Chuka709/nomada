<#macro emailLayout title="" button="">
<!doctype html><html lang="mn"><body style="margin:0;padding:24px 12px;background:#f3f4f2;font:15px/1.5 -apple-system,'Segoe UI',Roboto,Arial,sans-serif;color:#1b211f">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border:1px solid #dfe3e0;border-radius:8px"><tr><td style="padding:24px">
<#if title?has_content><h1 style="margin:0 0 12px;font-size:19px;line-height:1.35">${title}</h1></#if>
<#nested>
<#if button?has_content && link??><p style="margin:18px 0 0"><a href="${link}" style="display:inline-block;padding:9px 16px;background:#0f6b5c;color:#ffffff;border-radius:6px;text-decoration:none">${button}</a></p></#if>
</td></tr></table>
<p style="max-width:520px;margin:14px auto 0;font-size:13px;color:#5d6763">Nomada</p>
</td></tr></table></body></html>
</#macro>
