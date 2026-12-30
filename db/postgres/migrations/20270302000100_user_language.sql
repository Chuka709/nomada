-- M09 [P1]: интерфейсийн хэл (ADR-0031). Хоосон бол монгол.
-- Дарааллаар: энэ migration → API → вэб.

-- migrate:up
ALTER TABLE users ADD COLUMN language text CONSTRAINT users_language_check CHECK (language IN ('mn', 'en', 'ru'));

-- migrate:down
ALTER TABLE users DROP COLUMN language;
