/**
 * 다국어 TBM(D43) — 근로자 언어와 근로자 화면 글자.
 * 번역은 초안이다(개발 AI 작성) — 국적별 반장이 확인하기 전까지 화면에 「검수 필요」로 둔다.
 */
export type LangCode = 'zh' | 'vi' | 'uz' | 'th' | 'km' | 'ne' | 'id' | 'my' | 'mn' | 'ru' | 'en';

export interface LangInfo {
  code: LangCode;
  /** 관리자 화면 이름. */
  ko: string;
  /** 근로자 화면 이름(그 나라 글자). */
  native: string;
  /** 읽어주기(브라우저 음성) 언어 태그. */
  tts: string;
}

export const LANGS: readonly LangInfo[] = [
  { code: 'zh', ko: '중국어', native: '中文', tts: 'zh-CN' },
  { code: 'vi', ko: '베트남어', native: 'Tiếng Việt', tts: 'vi-VN' },
  { code: 'uz', ko: '우즈베크어', native: 'Oʻzbekcha', tts: 'uz-UZ' },
  { code: 'th', ko: '태국어', native: 'ไทย', tts: 'th-TH' },
  { code: 'km', ko: '크메르어(캄보디아)', native: 'ខ្មែរ', tts: 'km-KH' },
  { code: 'ne', ko: '네팔어', native: 'नेपाली', tts: 'ne-NP' },
  { code: 'id', ko: '인도네시아어', native: 'Bahasa Indonesia', tts: 'id-ID' },
  { code: 'my', ko: '미얀마어', native: 'မြန်မာ', tts: 'my-MM' },
  { code: 'mn', ko: '몽골어', native: 'Монгол', tts: 'mn-MN' },
  { code: 'ru', ko: '러시아어', native: 'Русский', tts: 'ru-RU' },
  { code: 'en', ko: '영어', native: 'English', tts: 'en-US' },
];

export const LANG_BY_CODE: Record<string, LangInfo> = Object.fromEntries(LANGS.map((l) => [l.code, l]));
export const KO_TTS = 'ko-KR';

/** 근로자 화면 글자. 열쇠 → 한국어 + 언어별. */
export type UiKey = 'pick' | 'today' | 'rules' | 'notes' | 'weather' | 'feels' | 'wind' | 'listen' | 'listenAll' | 'stop'
  | 'name' | 'team' | 'ack' | 'acked' | 'noVoice' | 'closed';

export const UI: Record<UiKey, { ko: string } & Record<LangCode, string>> = {
  pick: { ko: '언어를 고르세요', zh: '请选择语言', vi: 'Chọn ngôn ngữ của bạn', uz: 'Tilingizni tanlang', th: 'เลือกภาษาของคุณ', km: 'សូមជ្រើសរើសភាសា', ne: 'आफ्नो भाषा छान्नुहोस्', id: 'Pilih bahasa Anda', my: 'သင့်ဘာသာစကားကို ရွေးပါ', mn: 'Хэлээ сонгоно уу', ru: 'Выберите язык', en: 'Choose your language' },
  today: { ko: '오늘 작업', zh: '今日作业', vi: 'Công việc hôm nay', uz: 'Bugungi ish', th: 'งานวันนี้', km: 'ការងារថ្ងៃនេះ', ne: 'आजको काम', id: 'Pekerjaan hari ini', my: 'ယနေ့အလုပ်', mn: 'Өнөөдрийн ажил', ru: 'Работы на сегодня', en: "Today's work" },
  rules: { ko: '위험 요인과 안전 수칙', zh: '危险因素与安全守则', vi: 'Mối nguy và quy tắc an toàn', uz: 'Xavflar va xavfsizlik qoidalari', th: 'อันตรายและกฎความปลอดภัย', km: 'គ្រោះថ្នាក់ និងវិធានសុវត្ថិភាព', ne: 'जोखिम र सुरक्षा नियम', id: 'Bahaya dan aturan keselamatan', my: 'အန္တရာယ်များနှင့် ဘေးကင်းရေးစည်းကမ်းများ', mn: 'Аюул ба аюулгүй ажиллагааны дүрэм', ru: 'Опасности и правила безопасности', en: 'Hazards and safety rules' },
  notes: { ko: '전달 사항', zh: '传达事项', vi: 'Thông báo', uz: 'Eʼlonlar', th: 'เรื่องแจ้ง', km: 'សេចក្តីជូនដំណឹង', ne: 'सूचना', id: 'Pemberitahuan', my: 'အသိပေးချက်များ', mn: 'Мэдээлэл', ru: 'Объявления', en: 'Notices' },
  weather: { ko: '날씨', zh: '天气', vi: 'Thời tiết', uz: 'Ob-havo', th: 'สภาพอากาศ', km: 'អាកាសធាតុ', ne: 'मौसम', id: 'Cuaca', my: 'ရာသီဥတု', mn: 'Цаг агаар', ru: 'Погода', en: 'Weather' },
  feels: { ko: '체감', zh: '体感', vi: 'Cảm giác như', uz: 'Seziladi', th: 'รู้สึกเหมือน', km: 'មានអារម្មណ៍ដូច', ne: 'महसुस', id: 'Terasa', my: 'ခံစားရ', mn: 'Мэдрэгдэх', ru: 'Ощущается', en: 'Feels like' },
  wind: { ko: '바람', zh: '风', vi: 'Gió', uz: 'Shamol', th: 'ลม', km: 'ខ្យល់', ne: 'हावा', id: 'Angin', my: 'လေ', mn: 'Салхи', ru: 'Ветер', en: 'Wind' },
  listen: { ko: '듣기', zh: '收听', vi: 'Nghe', uz: 'Tinglash', th: 'ฟัง', km: 'ស្តាប់', ne: 'सुन्नुहोस्', id: 'Dengarkan', my: 'နားထောင်ရန်', mn: 'Сонсох', ru: 'Слушать', en: 'Listen' },
  listenAll: { ko: '전체 듣기', zh: '全部收听', vi: 'Nghe tất cả', uz: 'Hammasini tinglash', th: 'ฟังทั้งหมด', km: 'ស្តាប់ទាំងអស់', ne: 'सबै सुन्नुहोस्', id: 'Dengarkan semua', my: 'အားလုံး နားထောင်ရန်', mn: 'Бүгдийг сонсох', ru: 'Слушать всё', en: 'Listen to all' },
  stop: { ko: '멈추기', zh: '停止', vi: 'Dừng', uz: 'Toʻxtatish', th: 'หยุด', km: 'ឈប់', ne: 'रोक्नुहोस्', id: 'Berhenti', my: 'ရပ်ရန်', mn: 'Зогсоох', ru: 'Стоп', en: 'Stop' },
  name: { ko: '이름', zh: '姓名', vi: 'Họ tên', uz: 'Ism', th: 'ชื่อ', km: 'ឈ្មោះ', ne: 'नाम', id: 'Nama', my: 'အမည်', mn: 'Нэр', ru: 'Имя', en: 'Name' },
  team: { ko: '팀(선택)', zh: '班组（可选）', vi: 'Tổ (không bắt buộc)', uz: 'Brigada (ixtiyoriy)', th: 'ทีม (ไม่บังคับ)', km: 'ក្រុម (ស្រេចចិត្ត)', ne: 'टोली (ऐच्छिक)', id: 'Tim (opsional)', my: 'အဖွဲ့ (မဖြစ်မနေမဟုတ်)', mn: 'Баг (заавал биш)', ru: 'Бригада (необязательно)', en: 'Team (optional)' },
  ack: { ko: '확인했습니다', zh: '我已了解', vi: 'Tôi đã hiểu', uz: 'Tushundim', th: 'ฉันเข้าใจแล้ว', km: 'ខ្ញុំយល់ហើយ', ne: 'मैले बुझेँ', id: 'Saya mengerti', my: 'နားလည်ပါပြီ', mn: 'Би ойлголоо', ru: 'Я понял(а)', en: 'I understand' },
  acked: { ko: '확인되었습니다. 오늘도 안전하게 작업하세요!', zh: '已确认。今天也请安全作业！', vi: 'Đã xác nhận. Hôm nay hãy làm việc an toàn!', uz: 'Tasdiqlandi. Bugun ham xavfsiz ishlang!', th: 'ยืนยันแล้ว วันนี้ทำงานอย่างปลอดภัยนะ!', km: 'បានបញ្ជាក់។ សូមធ្វើការដោយសុវត្ថិភាព!', ne: 'पुष्टि भयो। आज पनि सुरक्षित काम गर्नुहोस्!', id: 'Terkonfirmasi. Bekerjalah dengan aman hari ini!', my: 'အတည်ပြုပြီးပါပြီ။ ယနေ့ ဘေးကင်းစွာ အလုပ်လုပ်ပါ!', mn: 'Баталгаажлаа. Өнөөдөр аюулгүй ажиллаарай!', ru: 'Подтверждено. Работайте безопасно!', en: 'Confirmed. Work safely today!' },
  noVoice: { ko: '이 기기에는 이 언어 음성이 없습니다. 화면의 글을 읽어 주세요.', zh: '本设备没有该语言的语音，请阅读文字。', vi: 'Thiết bị này không có giọng đọc cho ngôn ngữ này. Vui lòng đọc văn bản.', uz: 'Bu qurilmada ushbu til uchun ovoz yoʻq. Iltimos, matnni oʻqing.', th: 'อุปกรณ์นี้ไม่มีเสียงสำหรับภาษานี้ โปรดอ่านข้อความ', km: 'ឧបករណ៍នេះគ្មានសំឡេងសម្រាប់ភាសានេះទេ។ សូមអានអត្ថបទ។', ne: 'यो उपकरणमा यो भाषाको आवाज छैन। कृपया लेख पढ्नुहोस्।', id: 'Perangkat ini tidak memiliki suara untuk bahasa ini. Silakan baca teksnya.', my: 'ဤစက်တွင် ဤဘာသာစကားအတွက် အသံမရှိပါ။ စာကို ဖတ်ပါ။', mn: 'Энэ төхөөрөмжид энэ хэлний дуу хоолой байхгүй. Бичвэрийг уншина уу.', ru: 'На этом устройстве нет голоса для этого языка. Прочитайте текст.', en: 'This device has no voice for this language. Please read the text.' },
  closed: { ko: '이 TBM은 지금 열 수 없습니다.', zh: '该TBM目前无法打开。', vi: 'TBM này hiện không mở được.', uz: 'Bu TBM hozir ochiq emas.', th: 'TBM นี้เปิดไม่ได้ในขณะนี้', km: 'TBM នេះមិនអាចបើកបានទេឥឡូវនេះ។', ne: 'यो TBM अहिले खोल्न मिल्दैन।', id: 'TBM ini tidak tersedia sekarang.', my: 'ဤ TBM ကို ယခု ဖွင့်၍မရပါ။', mn: 'Энэ TBM-ийг одоо нээх боломжгүй.', ru: 'Этот инструктаж сейчас недоступен.', en: 'This TBM is not available now.' },
};

export function ui(key: UiKey, lang: LangCode | 'ko'): string {
  const row = UI[key];
  return lang === 'ko' ? row.ko : row[lang] ?? row.ko;
}
