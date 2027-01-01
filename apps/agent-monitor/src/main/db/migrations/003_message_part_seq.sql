-- 讓同一則訊息的全文片段可以依寫入順序還原（檢視完整 session 時使用）
ALTER TABLE message_part ADD COLUMN seq bigserial;
CREATE INDEX message_part_message_seq_idx ON message_part (message_id, seq);
