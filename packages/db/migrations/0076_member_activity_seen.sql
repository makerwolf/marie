-- 0076 what the owner has seen of another member's activity (ADR-0048 section 4).
--
-- Per viewing person and membership the highest audit sequence number the viewer has looked at. The list of what a member did reads the
-- audit log; this table only holds the mark. The audit log's own columns are not touched.

CREATE TABLE member_activity_seen (
  organization_id uuid        NOT NULL REFERENCES organization (id),
  viewer_user_id  uuid        NOT NULL REFERENCES app_user (id),
  membership_id   uuid        NOT NULL REFERENCES membership (id),
  seen_seq        bigint      NOT NULL CHECK (seen_seq >= 0),
  updated_at      timestamptz NOT NULL,
  PRIMARY KEY (organization_id, viewer_user_id, membership_id)
);
ALTER TABLE member_activity_seen ENABLE ROW LEVEL SECURITY;
ALTER TABLE member_activity_seen FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON member_activity_seen USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
GRANT SELECT, INSERT, UPDATE ON member_activity_seen TO marie_app;

-- The list reads the audit log by person: the person's own commands and those of their agents.
CREATE INDEX audit_event_by_actor ON audit_event (organization_id, actor_id, seq);
CREATE INDEX audit_event_by_principal ON audit_event (organization_id, (entry ->> 'onBehalfOfUserId'), seq);
