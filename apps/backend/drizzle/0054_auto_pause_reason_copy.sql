-- Texto visible del motivo de pausa automática (src/approval/publish-split.ts,
-- AUTO_PAUSE_REASON): el anterior unía dos ideas con una raya. El código compara
-- el motivo guardado contra la constante, así que las filas ya pausadas se
-- actualizan al texto nuevo para que se sigan reconociendo como pausa automática.
UPDATE `agent_managed_entities` SET `pause_reason` = 'El tag no pasó la validación y quedó en pausa hasta que se apruebe.' WHERE `pause_reason` = 'QA no aprobado — pendiente de aprobación';
