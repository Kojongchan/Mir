import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { spotOf, type Check } from '../../lib/equip/lift';
import { EquipPanel } from './EquipPanel';
import { EquipPins, EquipPlayer, playable } from './EquipOverlay';
import { EquipSheet } from './EquipSheet';
import { useEquip, type EquipHost } from './useEquip';

/** 「장비 운용 (시험)」(D57·D59): 통합모델 화면 위에 창·손잡이·재생을 얹는다. 통합모델 화면은 필요한 것만 빌려 준다(EquipHost). */
export default function EquipMode({ host, canEdit, model }: { host: EquipHost; canEdit: boolean; model: string }) {
  const eq = useEquip(host), [sheet, setSheet] = useState(false), { viewer } = host, { map } = eq;
  // 다른 메뉴(TBM·이슈)의 「3D에서 보기」: /equip?plan=… 이면 그 계획을 연다(한 번).
  const [params, setParams] = useSearchParams(), asked = params.get('plan'), opened = useRef<string | null>(null), { open } = eq;
  useEffect(() => { if (!asked || opened.current === asked) return; opened.current = asked; void open(asked); setParams({}, { replace: true }); }, [asked, open, setParams]);
  // 재생 막대가 덮는 만큼 3D 가운데를 위로.
  const player = playable(eq);
  useEffect(() => { viewer.setBottomInset(player ? 76 : 0); return () => viewer.setBottomInset(0); }, [viewer, player]);
  /** 걸리는 곳을 가까이. */
  const look = useCallback((c: Check) => {
    const p = map && c.cell !== undefined ? spotOf(map, c.cell) : null;
    if (p) viewer.frameBox([p[0] - 9, p[1] - 9, p[2] - 7, p[0] + 9, p[1] + 9, p[2] + 9]);
  }, [map, viewer]);
  return (
    <>
      <EquipPins eq={eq} viewer={viewer} onLook={look} />
      <EquipPanel eq={eq} canEdit={canEdit} onLook={look} onSheet={() => { eq.look(eq.main); setSheet(true); }} />
      <EquipPlayer eq={eq} />
      {eq.picking && !(eq.picking === 'member' && eq.way === 'member') && (
        <p className="equip-ask">{eq.picking === 'line' ? '가공전선 양 끝의 하부 지반을 차례로 클릭하세요' : eq.picking === 'yard' ? '인양 위치(야적·트레일러)의 지반을 클릭하세요' : eq.picking === 'member' ? '인양할 부재를 순서대로 클릭하세요' : `${eq.pair ? `크레인 ${eq.active + 1}호기를` : '크레인을'} 설치할 지반을 클릭하세요`}{' '}
          <span className="muted">{eq.picking === 'member' ? `${eq.members.length}개 추가됨 · Esc 완료` : 'Esc 취소'}</span></p>
      )}
      {sheet && <EquipSheet eq={eq} viewer={viewer} projectId={host.projectId} model={model} author={host.author} onClose={() => setSheet(false)} />}
    </>
  );
}
