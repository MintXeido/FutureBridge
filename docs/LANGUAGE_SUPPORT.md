# FutureBridge Language Support

FutureBridge add-on packs (`FutureBridge-RP-1.121926.48`, introduced in `1.121926.34`) include **all 29 official Minecraft Bedrock Edition locales** extracted directly from Mojang's `bedrock-samples-v1/resource_pack/texts/languages.json`.

In [PR #50](https://github.com/MintXeido/FutureBridge/pull/50) (`FB122526-1226` / `FB122926-0431`), **29 new localization keys** were added across all 29 locale `.lang` files covering:
- **Mode A Entity Portal Sync (`fb.entity.*`):** `/pen` → **My Companions** self-rollback UI, transfer status/quarantine notices, batch limit, sitting-pet skip, blocked-type notice, and horse/mount speed & jump caveat.
- **Experimental Features (`fb.sten.exp_*`):** `/sten` → **Experimental Features (WIP)** menu, default-OFF warning, and `entityPortalSync` toggle feedback.

> The optional PHP Web Dashboard remains **English-only** for beta.

## Included Native Minecraft Bedrock Locales (`29`)
- **English:** `en_US` *(default)*, `en_GB`
- **Spanish:** `es_ES`, `es_MX`
- **Portuguese:** `pt_PT`, `pt_BR`
- **French:** `fr_FR`, `fr_CA`
- **German / Dutch:** `de_DE`, `nl_NL`
- **Nordic:** `da_DK`, `fi_FI`, `nb_NO`, `sv_SE`
- **Central & Eastern Europe:** `bg_BG`, `cs_CZ`, `el_GR`, `hu_HU`, `it_IT`, `pl_PL`, `ru_RU`, `sk_SK`, `tr_TR`, `uk_UA`
- **Asia:** `id_ID`, `ja_JP`, `ko_KR`, `zh_CN`, `zh_TW`

## Requested Variants Not Natively Shipped by Minecraft Bedrock
Minecraft Bedrock selects resource-pack `.lang` files strictly from its built-in 29-locale list above. Unsupported regional codes automatically fall back to their nearest supported base locale inside the client:

| Requested Variant(s) | Client Fallback in Minecraft Bedrock |
| --- | --- |
| `en_UK`, `en_CA`, other English | `en_GB` / `en_US` |
| `es_PR`, `es_419`, `es_US`, `es_PH`, other Spanish | `es_MX` / `es_ES` |
| `de_AT`, `de_CH`, `de_LI`, `de_LU`, `de_BE` | `de_DE` |
| `nl_BE` | `nl_NL` |
| `fr_*` other French | `fr_FR` / `fr_CA` |
| `zh_HK`, `zh_SG` | `zh_TW` / `zh_CN` |
| `ru_BY`, `ru_MD` | `ru_RU` |
| `nn_NO`, `no_NO` | `nb_NO` |
| Arabic variants (`ar_*`), other African / Asian / European / Americas locales | `en_US` *(default until Mojang adds native client locale codes)* |
