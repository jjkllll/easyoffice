import type { Lang } from '@easyoffice/i18n'

/** Labels for the microphone button every AI composer shares. */
export interface AiVoiceLabels {
  /** tooltip / aria label on the idle microphone button */
  start: string
  /** the button while the mic is live; clicking it stops and transcribes */
  recording: string
  /** after the take, while the engine works */
  transcribing: string
  /** the take came back empty or the engine failed */
  failed: string
  /** getUserMedia refused (permission denied, no device) */
  noMic: string
  /** the take carried no speech-level audio (models hallucinate text on silence) */
  noSpeech: string
  /** the engine is not configured yet: Settings › Voice input still needs an endpoint */
  setupNeeded: string
}

export const AI_VOICE_LABELS: Record<Lang, AiVoiceLabels> = {
  zh: {
    start: '语音输入',
    recording: '录音中，点击结束',
    transcribing: '转写中…',
    failed: '语音识别失败',
    noMic: '无法访问麦克风',
    noSpeech: '未检测到语音，请靠近麦克风再说一次。',
    setupNeeded: '尚未配置语音输入，请到设置 › 语音输入 完成配置',
  },
  en: {
    start: 'Voice input',
    recording: 'Recording — click to stop',
    transcribing: 'Transcribing…',
    failed: 'Speech recognition failed',
    noMic: 'No microphone access',
    noSpeech: 'No speech detected — move closer to the microphone and try again.',
    setupNeeded: 'Voice input is not configured yet — finish it in Settings › Voice input',
  },
  ja: {
    start: '音声入力',
    recording: '録音中 — クリックで停止',
    transcribing: '文字起こし中…',
    failed: '音声認識に失敗しました',
    noMic: 'マイクにアクセスできません',
    noSpeech: '音声が検出されませんでした。マイクに近づいてもう一度お試しください。',
    setupNeeded: '音声入力が未設定です。設定 › 音声入力 で設定してください',
  },
  ko: {
    start: '음성 입력',
    recording: '녹음 중 — 클릭하여 중지',
    transcribing: '변환 중…',
    failed: '음성 인식 실패',
    noMic: '마이크에 접근할 수 없습니다',
    noSpeech: '음성이 감지되지 않았습니다. 마이크에 가까이 대고 다시 시도하세요.',
    setupNeeded: '음성 입력이 아직 설정되지 않았습니다. 설정 › 음성 입력에서 설정하세요',
  },
  fr: {
    start: 'Saisie vocale',
    recording: 'Enregistrement — cliquez pour arrêter',
    transcribing: 'Transcription…',
    failed: 'Échec de la reconnaissance vocale',
    noMic: 'Micro inaccessible',
    noSpeech: 'Aucune parole détectée — rapprochez-vous du micro et réessayez.',
    setupNeeded:
      "La saisie vocale n'est pas encore configurée — terminez dans Paramètres › Saisie vocale",
  },
  de: {
    start: 'Spracheingabe',
    recording: 'Aufnahme — zum Stoppen klicken',
    transcribing: 'Wird transkribiert…',
    failed: 'Spracherkennung fehlgeschlagen',
    noMic: 'Kein Mikrofonzugriff',
    noSpeech: 'Keine Sprache erkannt – näher ans Mikrofon gehen und erneut versuchen.',
    setupNeeded:
      'Spracheingabe ist noch nicht eingerichtet — unter Einstellungen › Spracheingabe abschließen',
  },
  es: {
    start: 'Entrada de voz',
    recording: 'Grabando — clic para parar',
    transcribing: 'Transcribiendo…',
    failed: 'Error de reconocimiento de voz',
    noMic: 'Sin acceso al micrófono',
    noSpeech: 'No se detectó voz: acércate al micrófono e inténtalo de nuevo.',
    setupNeeded: 'La entrada de voz aún no está configurada: termínala en Ajustes › Entrada de voz',
  },
  it: {
    start: 'Input vocale',
    recording: 'Registrazione — clicca per fermare',
    transcribing: 'Trascrizione…',
    failed: 'Riconoscimento vocale non riuscito',
    noMic: 'Nessun accesso al microfono',
    noSpeech: 'Nessuna voce rilevata: avvicinati al microfono e riprova.',
    setupNeeded: 'Input vocale non ancora configurato — completa in Impostazioni › Input vocale',
  },
  pt: {
    start: 'Entrada de voz',
    recording: 'A gravar — clique para parar',
    transcribing: 'A transcrever…',
    failed: 'Falha no reconhecimento de voz',
    noMic: 'Sem acesso ao microfone',
    noSpeech: 'Nenhuma fala detetada — aproxime-se do microfone e tente novamente.',
    setupNeeded: 'Entrada de voz ainda não configurada — conclua em Definições › Entrada de voz',
  },
  ru: {
    start: 'Голосовой ввод',
    recording: 'Запись — нажмите, чтобы остановить',
    transcribing: 'Распознавание…',
    failed: 'Не удалось распознать речь',
    noMic: 'Нет доступа к микрофону',
    noSpeech: 'Речь не обнаружена — подойдите ближе к микрофону и повторите.',
    setupNeeded: 'Голосовой ввод не настроен — завершите в Настройки › Голосовой ввод',
  },
  ar: {
    start: 'إدخال صوتي',
    recording: 'جارٍ التسجيل — انقر للإيقاف',
    transcribing: 'جارٍ التحويل…',
    failed: 'فشل التعرف على الكلام',
    noMic: 'تعذّر الوصول إلى الميكروفون',
    noSpeech: 'لم يُكتشف كلام — اقترب من الميكروفون وحاول مجددًا.',
    setupNeeded: 'الإدخال الصوتي غير مهيأ بعد — أكمل الإعداد في الإعدادات › الإدخال الصوتي',
  },
  th: {
    start: 'ป้อนด้วยเสียง',
    recording: 'กำลังบันทึก — คลิกเพื่อหยุด',
    transcribing: 'กำลังถอดเสียง…',
    failed: 'รู้จำเสียงไม่สำเร็จ',
    noMic: 'เข้าถึงไมโครโฟนไม่ได้',
    noSpeech: 'ไม่พบเสียงพูด — เข้าใกล้ไมโครโฟนแล้วลองอีกครั้ง',
    setupNeeded: 'ยังไม่ได้ตั้งค่าการป้อนด้วยเสียง — ตั้งค่าได้ที่ ตั้งค่า › การป้อนด้วยเสียง',
  },
  vi: {
    start: 'Nhập bằng giọng nói',
    recording: 'Đang ghi — nhấn để dừng',
    transcribing: 'Đang chuyển văn bản…',
    failed: 'Nhận dạng giọng nói thất bại',
    noMic: 'Không truy cập được micro',
    noSpeech: 'Không phát hiện giọng nói — lại gần micro và thử lại.',
    setupNeeded: 'Chưa cấu hình nhập giọng nói — hoàn tất trong Cài đặt › Nhập bằng giọng nói',
  },
  id: {
    start: 'Input suara',
    recording: 'Merekam — klik untuk berhenti',
    transcribing: 'Mentranskripsi…',
    failed: 'Pengenalan suara gagal',
    noMic: 'Tidak ada akses mikrofon',
    noSpeech: 'Tidak ada suara terdeteksi — dekatkan ke mikrofon dan coba lagi.',
    setupNeeded: 'Input suara belum dikonfigurasi — selesaikan di Pengaturan › Input suara',
  },
  ms: {
    start: 'Input suara',
    recording: 'Merakam — klik untuk berhenti',
    transcribing: 'Mentranskripsi…',
    failed: 'Pengecaman suara gagal',
    noMic: 'Tiada akses mikrofon',
    noSpeech: 'Tiada suara dikesan — dekatkan ke mikrofon dan cuba lagi.',
    setupNeeded: 'Input suara belum dikonfigurasi — lengkapkan di Tetapan › Input suara',
  },
  nl: {
    start: 'Spraakinvoer',
    recording: 'Opnemen — klik om te stoppen',
    transcribing: 'Transcriberen…',
    failed: 'Spraakherkenning mislukt',
    noMic: 'Geen microfoontoegang',
    noSpeech: 'Geen spraak gedetecteerd — kom dichter bij de microfoon en probeer opnieuw.',
    setupNeeded: 'Spraakinvoer is nog niet ingesteld — rond af bij Instellingen › Spraakinvoer',
  },
  pl: {
    start: 'Wprowadzanie głosem',
    recording: 'Nagrywanie — kliknij, aby zatrzymać',
    transcribing: 'Transkrypcja…',
    failed: 'Rozpoznawanie mowy nie powiodło się',
    noMic: 'Brak dostępu do mikrofonu',
    noSpeech: 'Nie wykryto mowy — zbliż się do mikrofonu i spróbuj ponownie.',
    setupNeeded:
      'Wprowadzanie głosem nie jest skonfigurowane — dokończ w Ustawienia › Wprowadzanie głosem',
  },
  cs: {
    start: 'Hlasový vstup',
    recording: 'Nahrávání — klikněte pro zastavení',
    transcribing: 'Přepis…',
    failed: 'Rozpoznání řeči se nezdařilo',
    noMic: 'Bez přístupu k mikrofonu',
    noSpeech: 'Nebyla rozpoznána řeč — přibližte se k mikrofonu a zkuste to znovu.',
    setupNeeded: 'Hlasový vstup není nastaven — dokončete v Nastavení › Hlasový vstup',
  },
  hu: {
    start: 'Beszédbevitel',
    recording: 'Felvétel — kattintson a leállításhoz',
    transcribing: 'Átírás…',
    failed: 'A beszédfelismerés nem sikerült',
    noMic: 'Nincs mikrofonhozzáférés',
    noSpeech: 'Nem érzékelt beszédet — menjen közelebb a mikrofonhoz, és próbálja újra.',
    setupNeeded: 'A beszédbevitel nincs beállítva — fejezze be a Beállítások › Beszédbevitel alatt',
  },
  he: {
    start: 'קלט קולי',
    recording: 'מקליט — לחצו לעצירה',
    transcribing: 'מתמלל…',
    failed: 'זיהוי הדיבור נכשל',
    noMic: 'אין גישה למיקרופון',
    noSpeech: 'לא זוהה דיבור — התקרבו למיקרופון ונסו שוב.',
    setupNeeded: 'הקלט קולי אינו מוגדר — השלימו בהגדרות › קלט קולי',
  },
  hi: {
    start: 'ध्वनि इनपुट',
    recording: 'रिकॉर्ड हो रहा है — रोकने के लिए क्लिक करें',
    transcribing: 'ट्रांसक्राइब हो रहा है…',
    failed: 'वाक् पहचान विफल',
    noMic: 'माइक्रोफ़ोन तक पहुँच नहीं',
    noSpeech: 'कोई भाषण नहीं मिला — माइक्रोफ़ोन के पास आकर फिर कोशिश करें।',
    setupNeeded: 'ध्वनि इनपुट कॉन्फ़िगर नहीं है — सेटिंग्स › ध्वनि इनपुट में पूरा करें',
  },
  'zh-TW': {
    start: '語音輸入',
    recording: '錄音中，點擊結束',
    transcribing: '轉寫中…',
    failed: '語音辨識失敗',
    noMic: '無法存取麥克風',
    noSpeech: '未偵測到語音，請靠近麥克風再說一次。',
    setupNeeded: '尚未設定語音輸入，請到設定 › 語音輸入 完成設定',
  },
  tr: {
    start: 'Sesli giriş',
    recording: 'Kaydediliyor — durdurmak için tıklayın',
    transcribing: 'Yazıya çevriliyor…',
    failed: 'Konuşma tanıma başarısız',
    noMic: 'Mikrofona erişim yok',
    noSpeech: 'Konuşma algılanmadı — mikrofona yaklaşıp tekrar deneyin.',
    setupNeeded: 'Sesli giriş yapılandırılmadı — Ayarlar › Sesli giriş bölümünde tamamlayın',
  },
}
