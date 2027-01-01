-- 0050 하도급 메뉴·기능 삭제(D42, 2026-12-12 사용자 「하도급에 대한 내용은 삭제하자, 메뉴도 지워버려」).
-- 화면·데이터층 코드는 같은 PR 에서 지웠다. 운영 DB 확인(2026-12-12): 계약 0건 · 지급 이력 0건 · 첨부 0건 · 저장소 파일 0개 —
-- 지워서 잃는 자료는 없다. 코드가 이 표를 더 이상 읽지 않게 된 뒤(병합 후) 적용한다.
-- 0008(subcontracts)·0046(subcontract_payments·첨부 대상)·0009·0023(표 목록) 은 고치지 않고 여기서 되돌린다.

-- 현장별 메뉴 설정에 남은 키
update public.projects
   set enabled_menus = array_remove(enabled_menus, 'subcontracts')
 where enabled_menus @> array['subcontracts']::text[];

-- 첨부(하도급 계약서) — 0건이지만 제약을 좁히기 전에 정리
delete from public.attachments where target_type = 'subcontract';
alter table public.attachments drop constraint if exists attachments_target_type_check;
alter table public.attachments add constraint attachments_target_type_check
  check (target_type in ('daily_log', 'post', 'issue', 'rfi', 'meeting', 'punch', 'asset', 'remote'));

-- 지급 이력 → 계약 순서(외래키). 정책·색인은 표와 함께 지워진다.
drop table if exists public.subcontract_payments;
drop table if exists public.subcontracts;

notify pgrst, 'reload schema';
