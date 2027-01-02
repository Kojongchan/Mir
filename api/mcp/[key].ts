// =====================================================================
// MIR — AI 연결(MCP) 서버. 사용자가 자기 Claude(사용자 지정 커넥터)·ChatGPT(개발자 모드)에 개인 연결 주소
//   https://<사이트>/api/mcp/<개인 토큰>
// 를 등록하면, 그 AI 가 플랫폼 자료를 읽고 결과를 저장한다 — AI 사용료는 각자의 구독(D32, 시험 구성).
// Streamable HTTP, 상태 없음(요청마다 서버를 만든다), JSON 응답. 도구는 api/_mcp-tools.ts.
// 권한: 주소 서명 확인 → 요청마다 지금 쓰는 주소인지(재발급하면 기존 주소 중지, 0060)와 프로젝트 멤버 역할 확인(빠지면 바로 막힘). 저장은 실무자 이상.
// Node 런타임: PDF 글 읽기·도면 그림(pdfjs + 캔버스)·큰 XER 처리에 엣지 메모리(128MB)가 모자라다.
// Required env: APS_CLIENT_ID / APS_CLIENT_SECRET + SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY (+ 선택 MCP_TOKEN_SECRET).
// =====================================================================
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { accFileBytes, modelObjects, pdfCells, pdfImages, pdfOutline, pdfText } from '../_mcp-acc.js';
import { mcpStore } from '../_mcp-store.js';
import { isCurrentLink, mcpSecret, verifyMcpToken } from '../_mcp-token.js';
import { MCP_INSTRUCTIONS, registerMcpPrompts, registerMcpTools } from '../_mcp-tools.js';
import { threadReader } from '../_sheet-thread.js';
import { readSheets, setSheetReader } from '../../src/lib/excel/readSheets.js';

export const config = { runtime: 'nodejs', maxDuration: 300 };

/** 「마지막 사용」은 이 간격으로만 적는다(요청마다 쓰지 않도록). */
const USED_EVERY_MS = 60_000;

const deny = (status: number, message: string) =>
  new Response(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message }, id: null }), { status, headers: { 'content-type': 'application/json' } });

// 올린 엑셀은 별도 스레드에서 읽는다 — 공정표(readScheduleFile)와 산출내역서 모두.
setSheetReader(threadReader({ parse: new URL('../../src/lib/excel/parse.js', import.meta.url).href, xlsx: import.meta.resolve('xlsx') }));
const sheetRows = async (bytes: Uint8Array): Promise<unknown[][]> => (await readSheets(bytes, { pick: 'boq', skipBlankRows: true }))[0]?.rows ?? [];

async function handle(req: Request): Promise<Response> {
  const key = decodeURIComponent(new URL(req.url).pathname.split('/').filter(Boolean).pop() ?? '');
  const secret = mcpSecret();
  const store = mcpStore();
  if (!secret || !store) return deny(503, 'AI 연결이 설정되지 않았습니다(서버 환경변수).');
  if (!process.env.APS_CLIENT_ID || !process.env.APS_CLIENT_SECRET) return deny(503, 'APS 환경변수 미설정');
  const claims = await verifyMcpToken(key, secret);
  // 401 을 주면 Claude·ChatGPT 가 OAuth 로그인 등록을 시도하다 엉뚱한 오류("로그인 서비스에 등록할 수 없습니다")를 낸다
  // — 이 주소는 OAuth 가 아니라 주소 자체가 열쇠이므로 404 로 답한다.
  if (!claims) return deny(404, '연결 주소가 틀렸습니다 — 플랫폼 「AI 연결」에 나오는 주소를 다시 등록하세요.');
  const [role, link] = await Promise.all([store.role(claims.u, claims.p), store.link(claims.u, claims.p)]);
  if (!isCurrentLink(claims, link?.rev ?? null)) return deny(404, '재발급되어 중지된 연결 주소입니다 — 플랫폼 「AI 연결」에 나오는 주소를 등록하세요.');
  if (!role) return deny(403, '이 프로젝트의 멤버가 아닙니다.');
  if (link && Date.now() - Date.parse(link.lastUsedAt ?? '1970-01-01') > USED_EVERY_MS) await store.touchLink(claims.u, claims.p);

  const server = new McpServer({ name: 'mir-4d5d', title: 'MIR 공정·공사비(4D/5D)·안전 TBM', version: '0.2.0' }, { instructions: MCP_INSTRUCTIONS });
  registerMcpTools(server, {
    projectId: claims.p, userId: claims.u, role, store,
    acc: { fileBytes: accFileBytes, pdfText, pdfCells, pdfOutline, pdfImages, modelObjects },
    sheetRows,
  });
  registerMcpPrompts(server);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(req);
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
