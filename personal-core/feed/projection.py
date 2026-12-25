HEADS = '''
WITH reported AS (
  SELECT DISTINCT o.item_id FROM feed_run d JOIN feed_observation o USING(run_id)
  WHERE d.source='jobs-v1' AND d.report_day=:day AND d.status!='failed' AND o.evidence IS NOT NULL
), current_evidence AS (
  SELECT o.item_id, o.revision, o.evidence, r.report_day, r.seq,
         row_number() OVER (PARTITION BY o.item_id ORDER BY r.seq DESC) AS rn
  FROM feed_observation o JOIN feed_item i USING(item_id,revision) JOIN feed_run r USING(run_id)
  WHERE o.evidence IS NOT NULL AND r.status!='failed'
)
SELECT i.item_id,i.revision,v.payload,e.evidence,e.report_day,
       coalesce(u.saved,0),coalesce(u.read_state,'unread'),coalesce(u.revision,0),
       t.item_id IS NOT NULL,prev.payload,chg.seq,chg.report_day,
       (SELECT count(*) FROM position p WHERE p.item_id=i.item_id),e.seq
FROM feed_item i JOIN feed_revision v USING(item_id,revision)
JOIN feed_run chg ON chg.run_id=v.run_id
LEFT JOIN feed_revision prev ON prev.item_id=i.item_id AND prev.revision=i.revision-1
LEFT JOIN feed_user u ON i.item_id=u.item_id
LEFT JOIN reported t ON t.item_id=i.item_id
LEFT JOIN current_evidence e ON e.item_id=i.item_id AND e.rn=1
WHERE i.kind='job' ORDER BY i.item_id LIMIT 10001
'''
