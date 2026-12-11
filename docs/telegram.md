# Avisos de Caja en Telegram

El grupo recibe un aviso al confirmar un servicio o un gasto de la Caja de un chofer.

| Operación | Contenido del mensaje |
| --- | --- |
| Nuevo servicio | Nombre del chofer, salida, llegada, valor en pesos y factura AFIP. |
| Nuevo gasto | Nombre del chofer y una línea con el concepto y el importe en pesos. Para un gasto cargado desde Administración, incluye el detalle registrado cuando amplía el concepto. |

## Servicios y factura AFIP

`notifyBillingRecordV2` procesa los servicios confirmados que Nuevo servicio guarda en `billing_records` con origen `driver_cashbox`. El importe corresponde al valor completo del viaje.

El aviso muestra el estado de la factura mientras se tramita. Cuando ARCA autoriza el comprobante en producción, `notifyArcaInvoiceTelegramV1` actualiza el mismo mensaje con el PDF. Ambos eventos comparten el registro de entrega de `telegram_notifications` para recuperar el mensaje en los reintentos.

## Gastos

`notifyCashboxExpenseTelegramV1` procesa las altas con acción `expense` de `driver_cashbox_operations`. Esta colección registra tanto los gastos diarios y mensuales del chofer como los gastos que Administración carga en su Caja. Si existe un documento asociado de `gastos`, se usa para recuperar el detalle del gasto.

## Publicación

El envío se ejecuta en Firebase Cloud Functions. La lista de avisos cambia cuando se despliegan las funciones, incluidas las que antes notificaban cierres, calendario y otras operaciones. El procedimiento de despliegue del proyecto está en el [README](../README.md).
