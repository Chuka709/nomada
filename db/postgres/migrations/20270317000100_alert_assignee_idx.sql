-- «Надад оноосон» анхааруулга (M02). Дэлгэцийн тэмдэг минут тутам асуудаг тул индексгүй бол 13 сарын мөрийг гүйлгэнэ.

-- migrate:up
-- compat: index-lock хуваасан хүснэгтэд CONCURRENTLY боломжгүй; хариуцагчтай мөр цөөн тул индекс хоромд үүснэ
CREATE INDEX alerts_assignee_idx ON alerts (tenant_id, assignee_id, fired_at DESC) WHERE assignee_id IS NOT NULL;

-- migrate:down
DROP INDEX alerts_assignee_idx;
