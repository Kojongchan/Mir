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
  | 'name' | 'team' | 'ack' | 'acked' | 'noVoice' | 'closed'
  | 'lang' | 'leader' | 'start' | 'health' | 'good' | 'bad' | 'badTip' | 'ppe' | 'understood' | 'sign' | 'signHint' | 'clear'
  | 'comment' | 'commentHint' | 'consent' | 'needSign' | 'needCheck' | 'newContent' | 'again' | 'koOnly' | 'closing' | 'qrHint'
  | 'already' | 'back' | 'where' | 'tapZoom';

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
  lang: { ko: '언어', zh: '语言', vi: 'Ngôn ngữ', uz: 'Til', th: 'ภาษา', km: 'ភាសា', ne: 'भाषा', id: 'Bahasa', my: 'ဘာသာစကား', mn: 'Хэл', ru: 'Язык', en: 'Language' },
  leader: { ko: '진행', zh: '主持人', vi: 'Người chủ trì', uz: 'Olib boruvchi', th: 'ผู้นำการประชุม', km: 'អ្នកដឹកនាំ', ne: 'सञ्चालक', id: 'Pemimpin', my: 'ဦးဆောင်သူ', mn: 'Удирдагч', ru: 'Ведущий', en: 'Leader' },
  start: { ko: '확인하고 서명하기', zh: '确认并签名', vi: 'Xác nhận và ký tên', uz: 'Tasdiqlash va imzolash', th: 'ยืนยันและลงชื่อ', km: 'បញ្ជាក់ និងចុះហត្ថលេខា', ne: 'पुष्टि गरी हस्ताक्षर गर्नुहोस्', id: 'Konfirmasi dan tanda tangan', my: 'အတည်ပြုပြီး လက်မှတ်ထိုးရန်', mn: 'Баталгаажуулж гарын үсэг зурах', ru: 'Подтвердить и подписать', en: 'Confirm and sign' },
  health: { ko: '오늘 몸 상태는 어떤가요?', zh: '今天身体状况如何？', vi: 'Hôm nay bạn thấy sức khỏe thế nào?', uz: 'Bugun oʻzingizni qanday his qilyapsiz?', th: 'วันนี้สุขภาพเป็นอย่างไรบ้าง?', km: 'ថ្ងៃនេះសុខភាពអ្នកយ៉ាងម៉េចដែរ?', ne: 'आज तपाईंको स्वास्थ्य कस्तो छ?', id: 'Bagaimana kondisi kesehatan Anda hari ini?', my: 'ယနေ့ ကျန်းမာရေး အခြေအနေ ဘယ်လိုရှိလဲ?', mn: 'Өнөөдөр бие тань ямар байна вэ?', ru: 'Как вы себя чувствуете сегодня?', en: 'How do you feel today?' },
  good: { ko: '좋음', zh: '良好', vi: 'Tốt', uz: 'Yaxshi', th: 'ดี', km: 'ល្អ', ne: 'राम्रो', id: 'Baik', my: 'ကောင်းသည်', mn: 'Сайн', ru: 'Хорошо', en: 'Good' },
  bad: { ko: '좋지 않음', zh: '不好', vi: 'Không tốt', uz: 'Yaxshi emas', th: 'ไม่ดี', km: 'មិនល្អ', ne: 'राम्रो छैन', id: 'Kurang baik', my: 'မကောင်းပါ', mn: 'Муу', ru: 'Плохо', en: 'Not good' },
  badTip: { ko: '몸이 좋지 않으면 작업 전에 반장에게 꼭 알리세요.', zh: '身体不适时，请在作业前务必告知班长。', vi: 'Nếu không khỏe, hãy báo cho tổ trưởng trước khi làm việc.', uz: 'Oʻzingizni yomon his qilsangiz, ishdan oldin brigadirga albatta ayting.', th: 'หากรู้สึกไม่สบาย ให้แจ้งหัวหน้าก่อนเริ่มงานทุกครั้ง', km: 'បើមិនស្រួលខ្លួន សូមប្រាប់ប្រធានក្រុមមុនពេលធ្វើការ។', ne: 'बिरामी महसुस भए काम सुरु गर्नु अघि टोली प्रमुखलाई अवश्य भन्नुहोस्।', id: 'Jika merasa kurang sehat, beri tahu mandor sebelum bekerja.', my: 'နေမကောင်းလျှင် အလုပ်မစမီ ခေါင်းဆောင်ကို အမြဲ ပြောပါ။', mn: 'Бие муу байвал ажил эхлэхээс өмнө ахлагчдаа заавал хэлээрэй.', ru: 'Если вы плохо себя чувствуете, обязательно сообщите бригадиру до начала работы.', en: 'If you feel unwell, tell your foreman before starting work.' },
  ppe: { ko: '보호구(안전모·안전화·안전대)를 착용했습니다', zh: '我已佩戴防护用品（安全帽、安全鞋、安全带）', vi: 'Tôi đã mang đồ bảo hộ (mũ, giày, dây an toàn)', uz: 'Himoya vositalarini (dubulgʻa, poyabzal, kamar) kiydim', th: 'ฉันสวมอุปกรณ์ป้องกัน (หมวก รองเท้า เข็มขัดนิรภัย) แล้ว', km: 'ខ្ញុំបានពាក់ឧបករណ៍ការពារ (មួក ស្បែកជើង ខ្សែក្រវាត់) ហើយ', ne: 'मैले सुरक्षा उपकरण (हेलमेट, जुत्ता, बेल्ट) लगाएँ', id: 'Saya sudah memakai APD (helm, sepatu, sabuk pengaman)', my: 'ကာကွယ်ရေးပစ္စည်း (ဦးထုပ်၊ ဖိနပ်၊ ခါးပတ်) ဝတ်ဆင်ပြီးပါပြီ', mn: 'Би хамгаалах хэрэгсэл (малгай, гутал, бүс) өмссөн', ru: 'Я в средствах защиты (каска, обувь, пояс)', en: 'I am wearing PPE (hard hat, safety shoes, harness)' },
  understood: { ko: '오늘 작업과 위험 요인을 이해했습니다', zh: '我已了解今日作业和危险因素', vi: 'Tôi đã hiểu công việc và các mối nguy hôm nay', uz: 'Bugungi ish va xavflarni tushundim', th: 'ฉันเข้าใจงานและอันตรายของวันนี้แล้ว', km: 'ខ្ញុំយល់ពីការងារ និងគ្រោះថ្នាក់ថ្ងៃនេះហើយ', ne: 'मैले आजको काम र जोखिम बुझेँ', id: 'Saya memahami pekerjaan dan bahaya hari ini', my: 'ယနေ့အလုပ်နှင့် အန္တရာယ်များကို နားလည်ပါပြီ', mn: 'Өнөөдрийн ажил, аюулыг ойлголоо', ru: 'Я понял(а) сегодняшние работы и опасности', en: "I understand today's work and hazards" },
  sign: { ko: '서명', zh: '签名', vi: 'Chữ ký', uz: 'Imzo', th: 'ลายเซ็น', km: 'ហត្ថលេខា', ne: 'हस्ताक्षर', id: 'Tanda tangan', my: 'လက်မှတ်', mn: 'Гарын үсэг', ru: 'Подпись', en: 'Signature' },
  signHint: { ko: '여기에 손가락으로 서명하세요', zh: '请用手指在此签名', vi: 'Ký tên bằng ngón tay tại đây', uz: 'Shu yerga barmogʻingiz bilan imzo qoʻying', th: 'เซ็นชื่อด้วยนิ้วที่นี่', km: 'សូមចុះហត្ថលេខាដោយម្រាមដៃនៅទីនេះ', ne: 'यहाँ औंलाले हस्ताक्षर गर्नुहोस्', id: 'Tanda tangan dengan jari di sini', my: 'ဤနေရာတွင် လက်ချောင်းဖြင့် လက်မှတ်ထိုးပါ', mn: 'Энд хуруугаараа гарын үсэг зурна уу', ru: 'Распишитесь здесь пальцем', en: 'Sign here with your finger' },
  clear: { ko: '다시 쓰기', zh: '重写', vi: 'Ký lại', uz: 'Qayta', th: 'เซ็นใหม่', km: 'សរសេរម្ដងទៀត', ne: 'फेरि लेख्नुहोस्', id: 'Ulangi', my: 'ပြန်ရေးရန်', mn: 'Дахин', ru: 'Стереть', en: 'Clear' },
  comment: { ko: '질문·위험 제보 (선택)', zh: '提问·报告危险（可选）', vi: 'Câu hỏi / báo nguy hiểm (không bắt buộc)', uz: 'Savol yoki xavf haqida xabar (ixtiyoriy)', th: 'คำถาม / แจ้งอันตราย (ไม่บังคับ)', km: 'សំណួរ / រាយការណ៍គ្រោះថ្នាក់ (ស្រេចចិត្ត)', ne: 'प्रश्न / जोखिम सूचना (ऐच्छिक)', id: 'Pertanyaan / laporan bahaya (opsional)', my: 'မေးခွန်း / အန္တရာယ် သတင်းပို့ (မဖြစ်မနေမဟုတ်)', mn: 'Асуулт / аюулын мэдээлэл (заавал биш)', ru: 'Вопрос / сообщение об опасности (необязательно)', en: 'Question / report a hazard (optional)' },
  commentHint: { ko: '모국어로 적어도 됩니다', zh: '可以用母语填写', vi: 'Có thể viết bằng tiếng mẹ đẻ', uz: 'Ona tilingizda yozishingiz mumkin', th: 'เขียนเป็นภาษาของคุณได้', km: 'អាចសរសេរជាភាសាកំណើតបាន', ne: 'आफ्नै भाषामा लेख्न सक्नुहुन्छ', id: 'Boleh ditulis dalam bahasa Anda', my: 'မိခင်ဘာသာဖြင့် ရေးနိုင်ပါသည်', mn: 'Эх хэлээрээ бичиж болно', ru: 'Можно писать на родном языке', en: 'You can write in your own language' },
  consent: { ko: '이름과 서명은 이 현장의 TBM 참석 기록에만 쓰입니다.', zh: '姓名和签名仅用于本工地的TBM出席记录。', vi: 'Họ tên và chữ ký chỉ dùng cho hồ sơ tham dự TBM của công trường này.', uz: 'Ism va imzo faqat ushbu obyektning TBM qatnashuv qaydi uchun ishlatiladi.', th: 'ชื่อและลายเซ็นใช้เฉพาะบันทึกการเข้าร่วม TBM ของไซต์นี้เท่านั้น', km: 'ឈ្មោះ និងហត្ថលេខាប្រើតែសម្រាប់កំណត់ត្រាចូលរួម TBM របស់ការដ្ឋាននេះប៉ុណ្ណោះ។', ne: 'नाम र हस्ताक्षर यस साइटको TBM उपस्थिति रेकर्डका लागि मात्र प्रयोग हुन्छ।', id: 'Nama dan tanda tangan hanya digunakan untuk catatan kehadiran TBM di lokasi ini.', my: 'အမည်နှင့် လက်မှတ်ကို ဤလုပ်ငန်းခွင်၏ TBM တက်ရောက်မှု မှတ်တမ်းအတွက်သာ အသုံးပြုပါသည်။', mn: 'Нэр, гарын үсгийг зөвхөн энэ талбайн TBM-ийн ирцийн бүртгэлд ашиглана.', ru: 'Имя и подпись используются только для учёта присутствия на инструктаже этого объекта.', en: "Your name and signature are used only for this site's TBM attendance record." },
  needSign: { ko: '서명을 해 주세요', zh: '请签名', vi: 'Vui lòng ký tên', uz: 'Iltimos, imzo qoʻying', th: 'กรุณาเซ็นชื่อ', km: 'សូមចុះហត្ថលេខា', ne: 'कृपया हस्ताक्षर गर्नुहोस्', id: 'Silakan tanda tangan', my: 'လက်မှတ်ထိုးပေးပါ', mn: 'Гарын үсэг зурна уу', ru: 'Пожалуйста, распишитесь', en: 'Please sign' },
  needCheck: { ko: '필수 항목에 체크해 주세요', zh: '请勾选必选项', vi: 'Vui lòng đánh dấu mục bắt buộc', uz: 'Majburiy bandni belgilang', th: 'กรุณาติ๊กช่องที่จำเป็น', km: 'សូមធីកចំណុចចាំបាច់', ne: 'अनिवार्य विकल्पमा चिन्ह लगाउनुहोस्', id: 'Centang pilihan yang wajib', my: 'မဖြစ်မနေ အချက်ကို အမှတ်ခြစ်ပါ', mn: 'Заавал бөглөх хэсгийг тэмдэглэнэ үү', ru: 'Отметьте обязательный пункт', en: 'Please tick the required item' },
  newContent: { ko: '새 내용이 추가되었습니다', zh: '有新内容', vi: 'Có nội dung mới', uz: 'Yangi maʼlumot qoʻshildi', th: 'มีเนื้อหาใหม่', km: 'មានខ្លឹមសារថ្មី', ne: 'नयाँ सामग्री थपियो', id: 'Ada konten baru', my: 'အကြောင်းအရာအသစ် ထပ်ထည့်ထားသည်', mn: 'Шинэ мэдээлэл нэмэгдлээ', ru: 'Добавлена новая информация', en: 'New content added' },
  again: { ko: '다른 사람 확인하기', zh: '为其他人确认', vi: 'Người khác xác nhận', uz: 'Boshqa odam tasdiqlashi', th: 'ให้คนอื่นยืนยัน', km: 'អ្នកផ្សេងបញ្ជាក់', ne: 'अर्को व्यक्तिले पुष्टि गर्ने', id: 'Konfirmasi orang lain', my: 'အခြားသူ အတည်ပြုရန်', mn: 'Өөр хүн баталгаажуулах', ru: 'Подтвердить другому человеку', en: 'Confirm for another person' },
  koOnly: { ko: '번역 준비 중 · 한국어 원문', zh: '翻译准备中 · 韩语原文', vi: 'Đang chuẩn bị bản dịch · bản gốc tiếng Hàn', uz: 'Tarjima tayyorlanmoqda · koreyscha asl matn', th: 'กำลังเตรียมคำแปล · ต้นฉบับภาษาเกาหลี', km: 'កំពុងរៀបចំការបកប្រែ · អត្ថបទដើមភាសាកូរ៉េ', ne: 'अनुवाद तयार हुँदैछ · कोरियाली मूल', id: 'Terjemahan sedang disiapkan · teks asli bahasa Korea', my: 'ဘာသာပြန်ပြင်ဆင်နေသည် · ကိုရီးယား မူရင်း', mn: 'Орчуулга бэлтгэгдэж байна · солонгос эх', ru: 'Перевод готовится · оригинал на корейском', en: 'Translation in progress · Korean original' },
  closing: { ko: '오늘도 무사고! 안전 작업!', zh: '今天也零事故！安全作业！', vi: 'Hôm nay không tai nạn! Làm việc an toàn!', uz: 'Bugun ham baxtsiz hodisasiz! Xavfsiz ishlaymiz!', th: 'วันนี้ไร้อุบัติเหตุ! ทำงานอย่างปลอดภัย!', km: 'ថ្ងៃនេះគ្មានគ្រោះថ្នាក់! ធ្វើការដោយសុវត្ថិភាព!', ne: 'आज पनि दुर्घटनारहित! सुरक्षित काम!', id: 'Hari ini tanpa kecelakaan! Bekerja dengan aman!', my: 'ယနေ့လည်း မတော်တဆမဖြစ်! ဘေးကင်းစွာ အလုပ်လုပ်!', mn: 'Өнөөдөр ч осолгүй! Аюулгүй ажиллая!', ru: 'Сегодня без происшествий! Работаем безопасно!', en: 'Zero accidents today! Work safely!' },
  qrHint: { ko: '휴대폰 카메라로 QR을 찍으면 내 언어로 볼 수 있습니다', zh: '用手机相机扫描二维码，即可用母语查看', vi: 'Quét mã QR bằng camera điện thoại để xem bằng ngôn ngữ của bạn', uz: 'Telefon kamerasi bilan QR kodni skanerlang va oʻz tilingizda koʻring', th: 'สแกน QR ด้วยกล้องโทรศัพท์เพื่อดูเป็นภาษาของคุณ', km: 'ស្កេន QR ដោយកាមេរ៉ាទូរស័ព្ទ ដើម្បីមើលជាភាសារបស់អ្នក', ne: 'फोनको क्यामेराले QR स्क्यान गरी आफ्नै भाषामा हेर्नुहोस्', id: 'Pindai QR dengan kamera ponsel untuk melihat dalam bahasa Anda', my: 'ဖုန်းကင်မရာဖြင့် QR ကို စကင်ဖတ်ပြီး သင့်ဘာသာဖြင့် ကြည့်ပါ', mn: 'Утасны камераар QR кодыг уншуулж өөрийн хэлээр үзээрэй', ru: 'Отсканируйте QR-код камерой телефона, чтобы читать на своём языке', en: 'Scan the QR code with your phone camera to read in your language' },
  already: { ko: '이 기기에서 이미 확인했습니다', zh: '本设备已确认', vi: 'Đã xác nhận trên thiết bị này', uz: 'Bu qurilmada tasdiqlangan', th: 'ยืนยันบนอุปกรณ์นี้แล้ว', km: 'បានបញ្ជាក់នៅលើឧបករណ៍នេះរួចហើយ', ne: 'यो उपकरणमा पुष्टि भइसकेको छ', id: 'Sudah dikonfirmasi di perangkat ini', my: 'ဤစက်တွင် အတည်ပြုပြီးပါပြီ', mn: 'Энэ төхөөрөмж дээр баталгаажсан', ru: 'Уже подтверждено на этом устройстве', en: 'Already confirmed on this device' },
  where: { ko: '작업 위치', zh: '作业位置', vi: 'Vị trí làm việc', uz: 'Ish joyi', th: 'ตำแหน่งงาน', km: 'ទីតាំងការងារ', ne: 'कामको स्थान', id: 'Lokasi kerja', my: 'အလုပ်နေရာ', mn: 'Ажлын байршил', ru: 'Место работы', en: 'Work location' },
  tapZoom: { ko: '눌러서 크게 보기', zh: '点击放大', vi: 'Chạm để phóng to', uz: 'Kattalashtirish uchun bosing', th: 'แตะเพื่อขยาย', km: 'ចុចដើម្បីពង្រីក', ne: 'ठूलो हेर्न थिच्नुहोस्', id: 'Ketuk untuk memperbesar', my: 'ချဲ့ကြည့်ရန် နှိပ်ပါ', mn: 'Томруулж харахын тулд дарна уу', ru: 'Нажмите, чтобы увеличить', en: 'Tap to enlarge' },
  back: { ko: '뒤로', zh: '返回', vi: 'Quay lại', uz: 'Orqaga', th: 'ย้อนกลับ', km: 'ត្រឡប់ក្រោយ', ne: 'पछाडि', id: 'Kembali', my: 'နောက်သို့', mn: 'Буцах', ru: 'Назад', en: 'Back' },
};

export function ui(key: UiKey, lang: LangCode | 'ko'): string {
  const row = UI[key];
  return lang === 'ko' ? row.ko : row[lang] ?? row.ko;
}
