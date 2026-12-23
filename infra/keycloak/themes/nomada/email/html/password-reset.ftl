<#import "template.ftl" as layout>
<@layout.emailLayout title=msg("passwordResetSubject") button=msg("passwordResetButton")>
<p style="margin:0 0 6px">${msg("passwordResetIntro")}</p>
<p style="margin:0 0 6px">${msg("linkExpiry", linkExpirationFormatter(linkExpiration))}</p>
</@layout.emailLayout>
