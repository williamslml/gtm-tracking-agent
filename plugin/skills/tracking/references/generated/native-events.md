<!-- Generado por scripts/generate-references.mjs. No lo edites a mano. -->

# Eventos nativos de cada plataforma

Nombres exactos que reconoce cada plataforma, con sus mayúsculas. Si uno representa la acción, úsalo en vez de crear uno propio.

## Google Analytics 4 (`ga4`)

`ad_impression`, `add_payment_info`, `add_shipping_info`, `add_to_cart`, `add_to_wishlist`, `begin_checkout`, `close_convert_lead`, `close_unconvert_lead`, `disqualify_lead`, `earn_virtual_currency`, `generate_lead`, `join_group`, `level_end`, `level_start`, `level_up`, `login`, `post_score`, `purchase`, `qualify_lead`, `refund`, `remove_from_cart`, `search`, `select_content`, `select_item`, `select_promotion`, `share`, `sign_up`, `spend_virtual_currency`, `tutorial_begin`, `tutorial_complete`, `unlock_achievement`, `view_cart`, `view_item`, `view_item_list`, `view_promotion`, `working_lead`

## Meta (Facebook) Pixel (`meta`)

`AddPaymentInfo`, `AddToCart`, `AddToWishlist`, `CompleteRegistration`, `Contact`, `CustomizeProduct`, `Donate`, `FindLocation`, `InitiateCheckout`, `Lead`, `PageView`, `Purchase`, `Schedule`, `Search`, `StartTrial`, `SubmitApplication`, `Subscribe`, `ViewContent`

## TikTok Pixel (`tiktok`)

`ViewContent`, `ClickButton`, `Search`, `AddToWishlist`, `AddToCart`, `InitiateCheckout`, `AddPaymentInfo`, `CompletePayment`, `PlaceAnOrder`, `Contact`, `Download`, `SubmitForm`, `CompleteRegistration`, `Subscribe`, `CustomizeProduct`, `FindLocation`, `Schedule`, `ApplicationApproval`, `StartTrial`, `SubmitApplication`, `Purchase`

## Bing / Microsoft UET (`bing`)

`add_payment_info`, `add_to_cart`, `add_to_wishlist`, `begin_checkout`, `checkout_progress`, `exception`, `generate_lead`, `login`, `page_view`, `purchase`, `refund`, `remove_from_cart`, `screen_view`, `search`, `select_content`, `set_checkout_option`, `share`, `sign_up`, `timing_complete`, `view_item`, `view_item_list`, `view_promotion`, `view_search_results`

## Sin lista de nombres

- Google Ads (`google_ads`): no lleva (La conversión se identifica por su ID y conversion label, no por un nombre.)
- Floodlight (Campaign Manager 360) (`floodlight`): no lleva (La conversión se identifica por group tag + activity tag, no por un nombre.)
- Microsoft Clarity (`clarity`): no lleva (Clarity no tiene tags de evento: solo la base.)
- LinkedIn (`linkedin`): no lleva (La conversión se identifica por su ID, no por un nombre.)
- X/Twitter Ads (`x_ads`): no lleva (El evento se identifica por su ID de conversión de Ads Manager (`event_id`/`conversion_id`), no por un nombre libre.)
- Otra plataforma (`custom`): campo de texto "eventName"
