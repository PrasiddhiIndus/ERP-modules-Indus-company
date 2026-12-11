-- No automatic reverse of payment_mode restoration — would risk losing Payment Mode data.
SELECT 'payment_mode restoration intentionally not reversed'::text AS notice;
