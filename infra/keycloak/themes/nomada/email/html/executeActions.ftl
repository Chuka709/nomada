<#import "template.ftl" as layout>
<#assign org = (user.attributes.organization)!"">
<@layout.emailLayout title=msg("executeActionsTitle") button=msg("executeActionsButton")>
<p style="margin:0 0 6px"><#if org?has_content>${msg("executeActionsOrganization", org)}<#else>${msg("executeActionsIntro")}</#if></p>
<#if requiredActions??><ul style="margin:0 0 6px;padding-left:20px"><#list requiredActions as a><li>${msg("requiredAction.${a}")}</li></#list></ul></#if>
<p style="margin:0 0 6px">${msg("linkExpiry", linkExpirationFormatter(linkExpiration))}</p>
</@layout.emailLayout>
