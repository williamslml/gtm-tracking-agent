<!-- Generado por scripts/generate-references.mjs. No lo edites a mano. -->

# Convención por defecto de eventos y parámetros

Nombres y parámetros que usa el plugin cuando la persona no da los suyos y ni Knowledge ni las convenciones del cliente tienen uno propio. No se guarda en las notas. `gtm_get_knowledge` la devuelve en `defaults`.

## Índice

- Ecommerce de GA4
- Estándar de GA4
- Personalizados
- Parámetros

## Ecommerce de GA4

Nombre y parámetros fijos.

| Evento | Qué mide | Parámetros |
| --- | --- | --- |
| `view_item_list` | El usuario visualiza una lista de productos. | `item_list_name`, `item_id` (opcional), `item_name` (opcional), `item_category`, `price` |
| `select_item` | Cuando selecciona un producto dentro de una lista. | `item_list_name`, `item_id` (opcional), `item_name` (opcional), `item_category`, `price` |
| `view_item` | Cuando visualiza el detalle de un producto. | `currency`, `value`, `item_id` (opcional), `item_name` (opcional), `item_category`, `price` |
| `add_to_cart` | Cuando agrega un producto al carrito. | `currency`, `value`, `item_id` (opcional), `item_name` (opcional), `item_category`, `price`, `quantity` (opcional) |
| `remove_from_cart` | Cuando elimina un producto del carrito. | `currency`, `value`, `item_id` (opcional), `item_name` (opcional), `item_category`, `price`, `quantity` (opcional) |
| `add_to_wishlist` | Cuando agrega un producto a favoritos/wishlist. | `currency`, `value`, `item_id` (opcional), `item_name` (opcional), `item_category`, `price` |
| `remove_from_wishlist` | Cuando quita un producto de favoritos/wishlist. | `currency`, `value`, `item_id` (opcional), `item_name` (opcional), `item_category`, `price` |
| `view_cart` | Cuando visualiza el carrito. | `currency`, `value`, `item_id` (opcional), `item_name` (opcional), `item_category`, `price`, `quantity` (opcional) |
| `begin_checkout` | Cuando inicia el proceso de checkout. | `currency`, `value`, `item_id` (opcional), `item_name` (opcional), `item_category`, `price`, `quantity` (opcional) |
| `add_shipping_info` | Cuando proporciona información de envío. | `currency`, `value`, `shipping_tier`, `item_id` (opcional), `item_name` (opcional), `item_category`, `price`, `quantity` (opcional) |
| `add_payment_info` | Cuando proporciona información de pago. | `currency`, `value`, `payment_type`, `item_id` (opcional), `item_name` (opcional), `item_category`, `price`, `quantity` (opcional) |
| `purchase` | Cuando completa una compra. | `transaction_id`, `currency`, `value`, `item_id` (opcional), `item_name` (opcional), `item_category`, `price`, `quantity` (opcional) |
| `refund` | Cuando se registra una devolución o reembolso. | `transaction_id`, `currency`, `value`, `item_id` (opcional), `item_name` (opcional), `item_category`, `price`, `quantity` (opcional) |
| `view_promotion` | Cuando visualiza una promoción. | `promotion_id`, `promotion_name` |
| `select_promotion` | Cuando interactúa/selecciona una promoción. | `promotion_id`, `promotion_name` |

## Estándar de GA4

| Evento | Qué mide | Parámetros |
| --- | --- | --- |
| `login` | Cuando un usuario intenta o logra iniciar sesión. | `method`, `section`, `sub_section`, `status` |
| `sign_up` | Cuando un usuario intenta o completa el registro. | `method`, `section`, `sub_section`, `status` |
| `search` | Cuando el usuario realiza una búsqueda. | `search_term`, `section` |
| `view_search_results` | El usuario ve los resultados de una búsqueda. | `search_term`, `section`, `content_type` |
| `share` | Cuando el usuario comparte contenido. | `content_type`, `item_id`, `method`, `section`, `sub_section`, `option` |
| `select_content` | El usuario selecciona contenido o un elemento. | `content_type`, `content_id`, `section`, `sub_section`, `option` |
| `generate_lead` | Cuando el usuario genera un lead. | `value` (opcional), `currency` (opcional) |
| `tutorial_begin` | Cuando el usuario comienza un tutorial. | ninguno |
| `tutorial_complete` | Cuando el usuario termina un tutorial. | ninguno |
| `join_group` | Cuando el usuario se une a un grupo o comunidad. | ninguno |
| `invite` | Cuando el usuario invita a otra persona. | `method` |
| `earn_virtual_currency` | Cuando el usuario obtiene moneda virtual. | `value`, `virtual_currency_name` |
| `spend_virtual_currency` | Cuando el usuario gasta moneda virtual. | `value`, `virtual_currency_name`, `item_name` |

## Personalizados

| Evento | Qué mide | Parámetros |
| --- | --- | --- |
| `menu_click` | Click en cualquier elemento de un menú del sitio. | `section`, `sub_section`, `option`, `sub_option` (opcional), `element_type` (opcional) |
| `link_click` | Click en texto vinculado. | `section`, `sub_section`, `option`, `target_url` (opcional) |
| `image_click` | Click en imagen vinculada. | `section`, `sub_section`, `option`, `element_type` (opcional), `position` (opcional), `target_url` (opcional) |
| `button_click` | Click en un elemento botón. | `section`, `sub_section`, `option` |
| `tab_click` | Click en una pestaña interna. | `section`, `sub_section`, `option` |
| `form_start` | Primera interacción con un campo del formulario. | `section`, `sub_section` |
| `form_step` | Carga de un paso en un formulario multi-paso. | `section`, `sub_section`, `step` |
| `form_send` | Al enviar un formulario completado. | `section`, `sub_section`, `status` |
| `form_success` | Confirmación de envío exitoso del formulario. | `section`, `sub_section` |
| `search_result_click` | Click en un resultado recomendado de la búsqueda. | `section`, `sub_section`, `option`, `search_term` |
| `modal_view` | Cada vez que aparece un modal. | `section`, `sub_section`, `description`, `status` (opcional) |
| `widget_chat` | Al abrir o cerrar la ventana de chat. | `section`, `status` |
| `media_play` | Interacción con un reproductor de audio o video. | `section`, `sub_section`, `option`, `content_type`, `status` |
| `embed_action` | Al interactuar con un elemento embebido. | `section`, `sub_section`, `option` |
| `card_view` | Cuando aparece una tarjeta en pantalla. | `section`, `sub_section`, `description` |
| `filter` | Aplicar o modificar un filtro sobre una lista. | `section`, `sub_section`, `option`, `sub_option` (opcional), `content_type`, `method` (opcional) |
| `file_download` | Al descargar un archivo. | `section`, `sub_section`, `option`, `target_url` (opcional) |
| `plan_selected` | El usuario elige un plan antes de contratarlo. | `item_id`, `item_name`, `price`, `currency` |
| `trial_start` | Cuando el usuario inicia una prueba gratuita. | `item_id`, `item_name` |
| `trial_conversion` | La prueba gratuita se convierte en plan pago. | `item_id`, `item_name`, `price`, `currency` |
| `subscription_upgrade` | Cuando el usuario mejora su plan de suscripción. | `item_id`, `item_name`, `price`, `currency`, `value` (opcional) |
| `subscription_downgrade` | Cuando el usuario baja de plan de suscripción. | `item_id`, `item_name`, `price`, `currency`, `value` (opcional) |
| `payment_failed` | Falla un cobro de la suscripción. | `item_id`, `item_name`, `error_type` |
| `subscription_cancel` | Cuando el usuario cancela su suscripción. | `item_id`, `item_name` |
| `check_availability` | Consulta de disponibilidad de un producto. | `section`, `item_id`, `item_name`, `content_type`, `method` |
| `cookie_consent` | El usuario acepta o rechaza las cookies. | `section`, `status` |
| `error` | Cuando ocurre un error visible para el usuario. | `section`, `error_type`, `description` (opcional) |

## Parámetros

| Parámetro | Qué es | Tipo |
| --- | --- | --- |
| `section` | Página donde ocurre la acción. Inicio: "home". | text |
| `sub_section` | Zona específica dentro de la sección. | text |
| `option` | Texto o nombre del elemento interactuado. | text |
| `element_type` | Tipo de elemento o módulo visual. | text |
| `position` | Orden del elemento dentro de la sección. | text |
| `target_url` | Página destino del enlace o elemento. | text |
| `status` | Estado final o resultado de la acción. | text |
| `search_term` | Término de búsqueda del usuario. | text |
| `method` | Medio o mecanismo de la acción. | text |
| `step` | Número o nombre del paso del formulario. | text |
| `sub_option` | Detalle más específico dentro de la opción. | text |
| `content_type` | Tipo de contenido interactuado. | text |
| `error_type` | Tipo de error ocurrido. | text |
| `description` | Texto descriptivo de lo que sucede en pantalla. | text |
| `user_id` | Identificador único del usuario. | text |
| `login_status` | Estado de la sesión del usuario. | text |
| `customer_type` | Tipo o nivel del cliente. | text |
| `content_id` | ID del contenido seleccionado. | text |
| `item_id` | ID del producto, plan o contenido. | text |
| `item_name` | Nombre del producto, plan o contenido. | text |
| `item_category` | Categoría principal del producto. | text |
| `item_list_name` | Nombre del listado donde se mostró el producto. | text |
| `price` | Precio unitario del producto o plan. | currency |
| `quantity` | Cantidad de unidades, si no se envía GA4 asume 1. | number |
| `currency` | Moneda de la transacción. | text |
| `value` | Valor monetario total de la acción realizada. | currency |
| `transaction_id` | ID único de la transacción. | text |
| `shipping_tier` | Tipo o método de envío seleccionado. | text |
| `payment_type` | Método de pago utilizado. | text |
| `promotion_id` | ID de la promoción visualizada o seleccionada. | text |
| `promotion_name` | Nombre de la promoción visualizada o seleccionada. | text |
| `virtual_currency_name` | Nombre de la moneda virtual. | text |
