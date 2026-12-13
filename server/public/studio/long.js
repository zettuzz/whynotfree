// Tab "Cắt clip dài": video dài (file trên máy / link YouTube / tải lên) → quét → danh sách đoạn hay có điểm + lý do →
// duyệt (xem lại, chỉnh mép, chọn kiểu) → dựng từng reel 9:16 thành edit thường (mở trong Studio #/edit/<id>).
// API: edit/long-http.mjs. Thiết kế: docs/design/cat-clip-dai.md. Chữ từ server/AI chỉ vào DOM qua textContent (P2, L9).
import { $, $$, el, t, I, icon, fmtDur, fmtMB, safeUrl, getJSON, postJSON, store as ls } from './util.js';
import { styleCard, markCards, wireDemoHover, openStyleDetail, styleName } from './style-lib.js';
import { YT_RE, parseT, checkLongForm, checkAddRange, serverErrField } from './long-form.js';

I.extend({
  'lg.h1': 'Cắt clip dài thành reels',
  'lg.sub': 'Podcast, livestream, buổi nói chuyện dài: AI nghe hết, chọn những đoạn đứng riêng được, chấm điểm và nói lý do. Bạn duyệt rồi dựng thành reel.',
  'lg.src': 'Nguồn video',
  'lg.src.path': 'File trên máy',
  'lg.src.url': 'Link YouTube',
  'lg.src.upload': 'Tải lên',
  'lg.pathPh': 'Ví dụ: D:\\Video\\podcast-tap-12.mp4',
  'lg.pathHint': 'Dán đường dẫn đầy đủ của file. Không phải chép file, nhanh hơn tải lên với video vài GB.',
  'lg.urlPh': 'https://www.youtube.com/watch?v=…',
  'lg.rights': 'Chỉ tải video bạn có quyền dùng: video của bạn, hoặc đã được chủ kênh cho phép.',
  'lg.yt.none': 'Cần cài yt-dlp để tải video YouTube.',
  'lg.yt.old': 'yt-dlp {v} đã cũ, YouTube có thể chặn. Nên cập nhật.',
  'lg.yt.ok': 'yt-dlp {v} sẵn sàng.',
  'lg.yt.install': 'Cài yt-dlp',
  'lg.yt.update': 'Cập nhật yt-dlp',
  'lg.yt.installing': 'Đang cài yt-dlp…',
  'lg.yt.fail': 'Cài yt-dlp không được: {e}',
  'lg.uploadHint': 'Chọn file video (tối đa 20 GB). File lớn nên dùng "File trên máy".',
  'lg.pick': 'Chọn file',
  'lg.lang': 'Ngôn ngữ nói',
  'lg.lang.auto': 'Tự nhận',
  'lg.lang.vi': 'Tiếng Việt',
  'lg.lang.en': 'Tiếng Anh',
  'lg.count': 'Số đoạn muốn lấy',
  'lg.len': 'Mỗi đoạn dài (giây)',
  'lg.lenFrom': 'từ',
  'lg.lenTo': 'đến',
  'lg.ratio': 'Khung reel',
  'lg.caps': 'Video gốc đã có phụ đề cứng (giữ nguyên, không chồng thêm phụ đề)',
  'lg.style': 'Kiểu edit chung',
  'lg.styleSub': 'Áp cho mọi đoạn. Mỗi đoạn đổi riêng được ở màn duyệt.',
  'lg.styleMore': 'Xem tất cả kiểu',
  'lg.styleLess': 'Thu gọn',
  'lg.notes': 'Dặn AI (chủ đề muốn ưu tiên, đoạn cần tránh)',
  'lg.notesPh': 'Ví dụ: ưu tiên đoạn nói về giá card đồ hoạ, bỏ phần quảng cáo đầu video',
  'lg.names': 'Tên riêng (cách nhau dấu phẩy)',
  'lg.namesPh': 'Ví dụ: ROG Astral, RTX 5080',
  'lg.auto': 'Quét xong tự dựng luôn',
  'lg.autoN': 'đoạn điểm cao nhất',
  'lg.go': 'Quét clip',
  'lg.sending': 'Đang gửi…',
  'lg.uploading': 'Đang tải lên {p}%',
  'lg.needSrc': 'Chưa có nguồn video.',
  'lg.needPath': 'Dán đường dẫn file video trên máy.',
  'lg.needUrl': 'Dán link video YouTube.',
  'lg.badUrl': 'Chỉ nhận link youtube.com hoặc youtu.be.',
  'lg.needFile': 'Chọn file video.',
  'lg.badLen': 'Độ dài: "đến" phải lớn hơn "từ".',
  'lg.badMin': 'Độ dài "từ": 10–120 giây.',
  'lg.badMax': 'Độ dài "đến": 15–180 giây.',
  'lg.badCount': 'Số reel: 1–40.',
  'lg.listH': 'Clip dài đã quét',
  'lg.listEmpty': 'Chưa có clip dài nào.',
  'lg.notReady': 'Cần cài phần Edit video trước (tab "Edit video của bạn").',
  'lg.back': 'Các clip dài',
  'lg.st.queued': 'Đang chờ',
  'lg.st.downloading': 'Đang tải về',
  'lg.st.scanning': 'Đang quét',
  'lg.st.selecting': 'Đang chọn đoạn',
  'lg.st.ready': 'Chờ duyệt',
  'lg.st.building': 'Đang dựng',
  'lg.st.done': 'Đã dựng',
  'lg.st.interrupted': 'Bị ngắt',
  'lg.st.error': 'Lỗi',
  'lg.st.partial': 'Dựng xong một phần',
  'lg.moreTools': 'Thêm',
  'lg.st.failed': 'Dựng lỗi hết',
  'lg.apiFallback': 'Khoá API lỗi, đang dùng OpenCode. Sửa khoá ở "Kiểm tra máy".',
  'lg.stage.download': 'Tải video',
  'lg.stage.preview': 'Chuẩn bị',
  'lg.stage.transcribe': 'Nghe lời',
  'lg.stage.visual': 'Xem hình',
  'lg.stage.select': 'Chọn đoạn hay',
  'lg.stop': 'Dừng',
  'lg.resume': 'Chạy tiếp',
  'lg.delete': 'Xoá hồ sơ',
  'lg.confirmDel': 'Xoá hồ sơ clip dài này? Reel đã dựng vẫn giữ trong "Các bản đã dựng".',
  'lg.scanWait': 'Máy đang nghe và xem toàn bộ video. Clip 1 tiếng mất khoảng 10–15 phút. Có thể đóng tab, quay lại sau.',
  'lg.cands': '{n} đoạn',
  'lg.picked': 'Đã chọn {n}/{m}',
  'lg.buildPicked': 'Dựng {n} đoạn đã chọn',
  'lg.buildTop': 'Tự dựng {n} đoạn điểm cao nhất',
  'lg.findMore': 'Tìm thêm đoạn',
  'lg.findAsk': 'Muốn AI tìm thêm đoạn kiểu gì? (để trống = tìm thêm như cũ)',
  'lg.add': 'Thêm đoạn tự chọn',
  'lg.addFrom': 'Từ (phút:giây)',
  'lg.addTo': 'Đến',
  'lg.addGo': 'Thêm',
  'lg.badTime': 'Giờ không hợp lệ. Viết kiểu 12:30.',
  'lg.badOrder': '"Đến" phải sau "Từ".',
  'lg.score': 'Điểm {s}/100',
  'lg.rank': 'Hạng {n}',
  'lg.manual': 'Tự thêm',
  'lg.play': 'Xem đoạn này',
  'lg.pickOne': 'Chọn dựng',
  'lg.styleOne': 'Kiểu edit',
  'lg.styleSame': 'Theo kiểu chung',
  'lg.inEarlier': 'Bắt đầu sớm hơn 1 chữ',
  'lg.inLater': 'Bắt đầu muộn hơn 1 chữ',
  'lg.outEarlier': 'Kết thúc sớm hơn 1 chữ',
  'lg.outLater': 'Kết thúc muộn hơn 1 chữ',
  'lg.sIn': 'Đầu',
  'lg.sOut': 'Cuối',
  'lg.sInA': 'Bắt đầu đoạn từ câu này',
  'lg.sOutA': 'Kết thúc đoạn ở câu này',
  'lg.wordsHint': 'Bấm câu để nghe. "Đầu"/"Cuối" dời điểm vào/ra tới đúng mép câu.',
  'lg.inLbl': 'Đầu',
  'lg.outLbl': 'Cuối',
  'lg.words': 'Lời trong đoạn',
  'lg.treatH': 'Cách xử lý',
  'lg.auto2': 'Tự động',
  'lg.tr.reframe': 'Khung',
  'lg.tr.captions': 'Phụ đề',
  'lg.tr.graphics': 'Đồ hoạ',
  'lg.tr.cut': 'Cắt',
  'lg.v.reframe.face': 'Bám mặt',
  'lg.v.reframe.fill': 'Lấp khung',
  'lg.v.reframe.none': 'Giữ khung',
  'lg.v.captions.on': 'Có phụ đề',
  'lg.v.captions.off': 'Không phụ đề',
  'lg.v.graphics.on': 'Có đồ hoạ',
  'lg.v.graphics.off': 'Không đồ hoạ',
  'lg.v.cut.tidy': 'Cắt khoảng lặng',
  'lg.v.cut.keep': 'Giữ nguyên lời',
  'lg.why.hasCaptions': 'video gốc có phụ đề',
  'lg.why.ratioSame': 'cùng khung với bản ra',
  'lg.why.ratioDiff': 'khác khung, lấp nền mờ',
  'lg.why.noCaptions': 'chưa có phụ đề',
  'lg.why.noFace': 'không thấy mặt người',
  'lg.why.smallFace': 'mặt nhỏ trong khung',
  'lg.why.multi': '2 người cùng khung',
  'lg.why.multicam': 'nhiều góc máy',
  'lg.why.oneFace': '1 người nói',
  'lg.w.tightIn': 'Đầu đoạn sát câu trước, có thể bị cụt',
  'lg.w.tightOut': 'Cuối đoạn sát câu sau, có thể bị cụt',
  'lg.w.short': 'Ngắn hơn độ dài bạn đặt',
  'lg.w.long': 'Dài hơn độ dài bạn đặt',
  'lg.w.tooLong': 'Quá 3 phút, nên cắt ngắn',
  'lg.w.multi': 'Có 2 người cùng khung: bản này bám người rõ nhất, chưa tự đổi theo người đang nói',
  'lg.reel.queued': 'Chờ dựng',
  'lg.reel.building': 'Đang dựng {p}%',
  'lg.reel.done': 'Đã dựng',
  'lg.reel.error': 'Dựng lỗi',
  'lg.reel.gone': 'Reel đã bị xoá',
  'lg.openStudio': 'Mở trong Studio',
  'lg.tokens': 'AI: {c} lượt, {i} token vào / {o} token ra',
  'lg.usd': ' · khoảng ${u}',
  'lg.noCands': 'Chưa tìm được đoạn nào. Thử "Tìm thêm đoạn" với lời dặn khác, hoặc tự thêm đoạn.',
  'lg.del': 'Xoá đoạn',
  'lg.log': 'Nhật ký',
  'lg.dur': '{d} · {n} đoạn · {r} reel',
}, {
  'lg.h1': 'Cut a long video into reels',
  'lg.sub': 'Podcasts, livestreams, long talks: AI listens to all of it, picks moments that stand on their own, scores them and says why. You review, then build them into reels.',
  'lg.src': 'Video source',
  'lg.src.path': 'File on this computer',
  'lg.src.url': 'YouTube link',
  'lg.src.upload': 'Upload',
  'lg.pathPh': 'e.g. D:\\Videos\\podcast-ep-12.mp4',
  'lg.pathHint': 'Paste the full path of the file. Nothing is copied, so it is faster than uploading a multi-GB video.',
  'lg.urlPh': 'https://www.youtube.com/watch?v=…',
  'lg.rights': 'Only download videos you have the right to use: your own, or ones the channel owner allowed.',
  'lg.yt.none': 'yt-dlp is needed to download YouTube videos.',
  'lg.yt.old': 'yt-dlp {v} is old and YouTube may block it. Update recommended.',
  'lg.yt.ok': 'yt-dlp {v} ready.',
  'lg.yt.install': 'Install yt-dlp',
  'lg.yt.update': 'Update yt-dlp',
  'lg.yt.installing': 'Installing yt-dlp…',
  'lg.yt.fail': 'Could not install yt-dlp: {e}',
  'lg.uploadHint': 'Pick a video file (up to 20 GB). For big files use "File on this computer".',
  'lg.pick': 'Choose file',
  'lg.lang': 'Spoken language',
  'lg.lang.auto': 'Detect',
  'lg.lang.vi': 'Vietnamese',
  'lg.lang.en': 'English',
  'lg.count': 'How many clips',
  'lg.len': 'Each clip length (seconds)',
  'lg.lenFrom': 'from',
  'lg.lenTo': 'to',
  'lg.ratio': 'Reel frame',
  'lg.caps': 'The source already has burned-in captions (keep them, add no captions)',
  'lg.style': 'Edit style for all',
  'lg.styleSub': 'Applies to every clip. You can change any clip on the review screen.',
  'lg.styleMore': 'See all styles',
  'lg.styleLess': 'Show less',
  'lg.notes': 'Notes for the AI (topics to favour, parts to skip)',
  'lg.notesPh': 'e.g. favour the parts about GPU prices, skip the sponsor read at the start',
  'lg.names': 'Proper names (comma separated)',
  'lg.namesPh': 'e.g. ROG Astral, RTX 5080',
  'lg.auto': 'Build automatically after scanning:',
  'lg.autoN': 'top-scoring clips',
  'lg.go': 'Scan video',
  'lg.sending': 'Sending…',
  'lg.uploading': 'Uploading {p}%',
  'lg.needSrc': 'No video source yet.',
  'lg.needPath': 'Paste the path of a video file on this computer.',
  'lg.needUrl': 'Paste a YouTube video link.',
  'lg.badUrl': 'Only youtube.com or youtu.be links are accepted.',
  'lg.needFile': 'Choose a video file.',
  'lg.badLen': 'Length: "to" must be larger than "from".',
  'lg.badMin': 'Length "from": 10–120 seconds.',
  'lg.badMax': 'Length "to": 15–180 seconds.',
  'lg.badCount': 'Number of reels: 1–40.',
  'lg.listH': 'Scanned long videos',
  'lg.listEmpty': 'No long videos yet.',
  'lg.notReady': 'Install the video editing part first (tab "Edit your video").',
  'lg.back': 'Long videos',
  'lg.st.queued': 'Waiting',
  'lg.st.downloading': 'Downloading',
  'lg.st.scanning': 'Scanning',
  'lg.st.selecting': 'Picking clips',
  'lg.st.ready': 'Ready to review',
  'lg.st.building': 'Building',
  'lg.st.done': 'Built',
  'lg.st.interrupted': 'Interrupted',
  'lg.st.error': 'Error',
  'lg.st.partial': 'Partly built',
  'lg.moreTools': 'More',
  'lg.st.failed': 'All reels failed',
  'lg.apiFallback': 'API key rejected, using OpenCode instead. Fix the key in "Check setup".',
  'lg.stage.download': 'Download',
  'lg.stage.preview': 'Prepare',
  'lg.stage.transcribe': 'Listen',
  'lg.stage.visual': 'Look',
  'lg.stage.select': 'Pick moments',
  'lg.stop': 'Stop',
  'lg.resume': 'Continue',
  'lg.delete': 'Delete project',
  'lg.confirmDel': 'Delete this long-video project? Reels already built stay in "Your edits".',
  'lg.scanWait': 'Listening to and looking at the whole video. A 1-hour video takes about 10–15 minutes. You can close the tab and come back.',
  'lg.cands': '{n} clips',
  'lg.picked': '{n}/{m} picked',
  'lg.buildPicked': 'Build {n} picked clips',
  'lg.buildTop': 'Auto-build the top {n} clips',
  'lg.findMore': 'Find more clips',
  'lg.findAsk': 'What kind of clips should the AI look for? (leave empty = more of the same)',
  'lg.add': 'Add your own clip',
  'lg.addFrom': 'From (min:sec)',
  'lg.addTo': 'To',
  'lg.addGo': 'Add',
  'lg.badTime': 'Invalid time. Write it like 12:30.',
  'lg.badOrder': '"To" must be after "From".',
  'lg.score': 'Score {s}/100',
  'lg.rank': 'Rank {n}',
  'lg.manual': 'Added by you',
  'lg.play': 'Play this clip',
  'lg.pickOne': 'Build',
  'lg.styleOne': 'Edit style',
  'lg.styleSame': 'Same as all',
  'lg.inEarlier': 'Start one word earlier',
  'lg.inLater': 'Start one word later',
  'lg.outEarlier': 'End one word earlier',
  'lg.outLater': 'End one word later',
  'lg.sIn': 'Start',
  'lg.sOut': 'End',
  'lg.sInA': 'Start the clip at this sentence',
  'lg.sOutA': 'End the clip at this sentence',
  'lg.wordsHint': 'Click a sentence to hear it. "Start"/"End" move the in/out point to that sentence edge.',
  'lg.inLbl': 'Start',
  'lg.outLbl': 'End',
  'lg.words': 'Words in this clip',
  'lg.treatH': 'Treatment',
  'lg.auto2': 'Auto',
  'lg.tr.reframe': 'Frame',
  'lg.tr.captions': 'Captions',
  'lg.tr.graphics': 'Graphics',
  'lg.tr.cut': 'Cut',
  'lg.v.reframe.face': 'Follow face',
  'lg.v.reframe.fill': 'Fill frame',
  'lg.v.reframe.none': 'Keep frame',
  'lg.v.captions.on': 'Captions',
  'lg.v.captions.off': 'No captions',
  'lg.v.graphics.on': 'Graphics',
  'lg.v.graphics.off': 'No graphics',
  'lg.v.cut.tidy': 'Trim pauses',
  'lg.v.cut.keep': 'Keep every word',
  'lg.why.hasCaptions': 'source has captions',
  'lg.why.ratioSame': 'same frame as output',
  'lg.why.ratioDiff': 'different frame, blurred fill',
  'lg.why.noCaptions': 'no captions yet',
  'lg.why.noFace': 'no face found',
  'lg.why.smallFace': 'small face in frame',
  'lg.why.multi': '2 people in frame',
  'lg.why.multicam': 'several camera angles',
  'lg.why.oneFace': 'one speaker',
  'lg.w.tightIn': 'Starts right after the previous sentence, may sound cut off',
  'lg.w.tightOut': 'Ends right before the next sentence, may sound cut off',
  'lg.w.short': 'Shorter than the length you set',
  'lg.w.long': 'Longer than the length you set',
  'lg.w.tooLong': 'Over 3 minutes, consider trimming',
  'lg.w.multi': 'Two people in frame: this version follows the clearest face and does not switch to whoever is talking yet',
  'lg.reel.queued': 'Waiting to build',
  'lg.reel.building': 'Building {p}%',
  'lg.reel.done': 'Built',
  'lg.reel.error': 'Build failed',
  'lg.reel.gone': 'Reel was deleted',
  'lg.openStudio': 'Open in Studio',
  'lg.tokens': 'AI: {c} calls, {i} tokens in / {o} tokens out',
  'lg.usd': ' · about ${u}',
  'lg.noCands': 'No clips found yet. Try "Find more clips" with different notes, or add one yourself.',
  'lg.del': 'Remove clip',
  'lg.log': 'Log',
  'lg.dur': '{d} · {n} clips · {r} reels',
});

const BUSY = ['queued', 'downloading', 'scanning', 'selecting', 'building'];
const RATIOS = ['9:16', '16:9', '4:3', '3:4'];
const TREAT_UI = { reframe: ['face', 'fill', 'none'], captions: ['on', 'off'], graphics: ['on', 'off'], cut: ['tidy', 'keep'] };
const S = {
  opts: null, styles: [], noServer: false, src: ls.get('lumreels.lg.src', 'path'), file: null, style: ls.get('lumreels.lg.style', 'podcast-trich-doan'),
  ratio: ls.get('lumreels.lg.ratio', '9:16'), allStyles: false, sending: false, list: null, id: null, v: null, timer: null, ytTimer: null, open: new Set(), words: new Map(), playEnd: null,
};
const root = $('#longTab');
const styleById = (id) => S.styles.find((s) => s.id === id);
const fmtNum = (n) => Number(n || 0).toLocaleString(I.locale);

// ---- khung trang (dựng 1 lần) ----
const wrap = el('div', 'lg-shell');
const err = el('p', 'err', null, { role: 'alert' });
const viewNew = el('div', 'lg-new');
const viewOne = el('div', 'lg-one'); viewOne.hidden = true;
wrap.append(viewNew, viewOne);
root.append(wrap);

function field(labelKey, control, id, hint) {
  const f = el('div', 'lg-f');
  const lab = el('label', null, t(labelKey), { for: id }); lab.dataset.i18n = labelKey;
  control.id = id;
  f.append(lab, control);
  if (hint) f.append(hint);
  return f;
}
const txt = (tag, cls, key, attrs) => { const e = el(tag, cls, t(key), attrs); e.dataset.i18n = key; return e; };
// lỗi ngay dưới ô: <p class="err lg-ferr" id="<ô>Err">, ô có aria-invalid + aria-describedby; focus + cuộn tới ô
const ferrBox = (control) => control.closest('.lg-f') || control.closest('.lg-pane') || control.closest('.lg-add') || control.parentElement;
function fieldErr(control, msg, { focus = true } = {}) {
  const id = control.id + 'Err';
  let p = document.getElementById(id);
  const ids = (control.getAttribute('aria-describedby') || '').split(/\s+/).filter((x) => x && x !== id);
  if (!msg) {
    p?.remove(); control.removeAttribute('aria-invalid');
    if (ids.length) control.setAttribute('aria-describedby', ids.join(' ')); else control.removeAttribute('aria-describedby');
    return;
  }
  if (!p) { p = el('p', 'err lg-ferr', null, { id }); ferrBox(control).append(p); }
  p.textContent = msg;
  control.setAttribute('aria-invalid', 'true');
  control.setAttribute('aria-describedby', [...ids, id].join(' '));
  if (focus) {
    control.focus({ preventScroll: true });
    control.scrollIntoView({ block: 'center', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
}
// gõ lại / chọn lại → xoá lỗi của ô đó
const clearOnEdit = (...cs) => cs.forEach((c) => ['input', 'change'].forEach((ev) => c.addEventListener(ev, () => fieldErr(c, ''))));

// --- màn nhập ---
const h1 = txt('h1', null, 'lg.h1');
const sub = txt('p', 'cr-sub', 'lg.sub');
const srcBox = el('section', 'lg-card');
const srcH = el('h2', null, t('lg.src'), { id: 'lgSrcH' }); srcH.dataset.i18n = 'lg.src';
const seg = el('div', 'lg-seg', null, { role: 'tablist', 'aria-labelledby': 'lgSrcH' });
['path', 'url', 'upload'].forEach((k) => { const b = txt('button', 'lg-segb', 'lg.src.' + k, { type: 'button', role: 'tab', 'data-src': k }); seg.append(b); });
const inPath = el('input', 'ed-in mono', null, { type: 'text', autocomplete: 'off', spellcheck: 'false', 'data-i18n-placeholder': 'lg.pathPh' });
inPath.placeholder = t('lg.pathPh');
const pathPane = el('div', 'lg-pane', null, { 'data-pane': 'path' });
pathPane.append(field('lg.src.path', inPath, 'lgPath', txt('p', 'lg-hint', 'lg.pathHint')));
const inUrl = el('input', 'ed-in mono', null, { type: 'url', inputmode: 'url', autocomplete: 'off', spellcheck: 'false' });
inUrl.placeholder = t('lg.urlPh');
const ytLine = el('div', 'lg-yt');
const ytText = el('span', 'lg-yt-t', null, { role: 'status', 'aria-live': 'polite' });
const ytBtn = el('button', 'btn ghost sm', null, { type: 'button' }); ytBtn.hidden = true;
ytLine.append(ytText, ytBtn);
const urlPane = el('div', 'lg-pane', null, { 'data-pane': 'url' });
urlPane.append(field('lg.src.url', inUrl, 'lgUrl'), txt('p', 'lg-rights', 'lg.rights'), ytLine);
const inFile = el('input', null, null, { type: 'file', accept: 'video/*,.mkv,.mov,.mts,.m2ts', hidden: true, id: 'lgFile' });
const fileBtn = el('button', 'btn ghost', null, { type: 'button', id: 'lgFileBtn' }); fileBtn.append(icon('upload'), txt('span', null, 'lg.pick'));
const fileName = el('span', 'lg-file');
const upPane = el('div', 'lg-pane', null, { 'data-pane': 'upload' });
const upRow = el('div', 'lg-row'); upRow.append(fileBtn, fileName);
upPane.append(inFile, upRow, txt('p', 'lg-hint', 'lg.uploadHint'));
srcBox.append(srcH, seg, pathPane, urlPane, upPane);

const optBox = el('section', 'lg-card lg-opts');
const selLang = el('select', 'ed-in');
['auto', 'vi', 'en'].forEach((k) => selLang.append(txt('option', null, 'lg.lang.' + k, { value: k })));
selLang.value = ls.get('lumreels.lg.lang', 'auto');
const inCount = el('input', 'ed-in mono', null, { type: 'number', min: '1', max: '40', step: '1', value: String(ls.get('lumreels.lg.count', 12)) });
const inMin = el('input', 'ed-in mono', null, { type: 'number', min: '10', max: '120', step: '5', value: String(ls.get('lumreels.lg.min', 20)), 'aria-label': t('lg.lenFrom'), id: 'lgMin' });
const inMax = el('input', 'ed-in mono', null, { type: 'number', min: '15', max: '180', step: '5', value: String(ls.get('lumreels.lg.max', 60)), 'aria-label': t('lg.lenTo'), id: 'lgMax' });
const lenRow = el('div', 'lg-len', null, { role: 'group', 'aria-labelledby': 'lgLenH' });
lenRow.append(txt('span', null, 'lg.lenFrom'), inMin, txt('span', null, 'lg.lenTo'), inMax);
const lenF = el('div', 'lg-f'); const lenH = txt('span', 'lg-lab', 'lg.len', { id: 'lgLenH' }); lenF.append(lenH, lenRow);
const ratioRow = el('div', 'ratios lg-ratios', null, { role: 'radiogroup', 'aria-labelledby': 'lgRatioH' });
RATIOS.forEach((r) => {
  const [w, h] = r.split(':');
  const b = el('button', 'ratio', null, { type: 'button', role: 'radio', 'data-ratio': r });
  const i = el('i', null, null, { 'aria-hidden': 'true' }); i.style.setProperty('--w', w); i.style.setProperty('--h', h);
  b.append(i, el('span', null, r)); ratioRow.append(b);
});
const ratioF = el('div', 'lg-f'); ratioF.append(txt('span', 'lg-lab', 'lg.ratio', { id: 'lgRatioH' }), ratioRow);
const capsChk = el('input', null, null, { type: 'checkbox', id: 'lgCaps' });
const capsL = el('label', 'ed-check', null, { for: 'lgCaps' }); capsL.append(capsChk, txt('span', null, 'lg.caps'));
const grid = el('div', 'lg-grid');
grid.append(field('lg.lang', selLang, 'lgLang'), field('lg.count', inCount, 'lgCount'), lenF, ratioF);
optBox.append(grid, capsL);

const styBox = el('section', 'lg-card');
const styHead = el('div', 'cr-listh');
const styH = txt('h2', null, 'lg.style', { id: 'lgStyH' });
const styMore = el('button', 'cr-link', null, { type: 'button', 'aria-expanded': 'false' });
styHead.append(styH, styMore);
const styLib = el('div', 'sty-lib lg-lib', null, { role: 'radiogroup', 'aria-labelledby': 'lgStyH' });
styBox.append(styHead, txt('p', 'cr-sub', 'lg.styleSub'), styLib);
wireDemoHover(styLib);

const moreBox = el('section', 'lg-card');
const inNotes = el('textarea', null, null, { rows: '2', maxlength: '2000' }); inNotes.placeholder = t('lg.notesPh');
const inNames = el('input', 'ed-in', null, { type: 'text', maxlength: '400', autocomplete: 'off' }); inNames.placeholder = t('lg.namesPh');
inNames.value = (ls.get('lumreels.cr.names', []) || []).filter((x) => typeof x === 'string').join(', ');
const autoChk = el('input', null, null, { type: 'checkbox', id: 'lgAuto' });
const autoN = el('input', 'ed-in mono lg-autoN', null, { type: 'number', min: '1', max: '40', step: '1', value: '3', 'aria-label': t('lg.autoN') });
const autoL = el('div', 'lg-autorow');
const autoLab = el('label', 'ed-check', null, { for: 'lgAuto' }); autoLab.append(autoChk, txt('span', null, 'lg.auto'));
autoL.append(autoLab, autoN, txt('span', 'lg-autot', 'lg.autoN'));
moreBox.append(field('lg.notes', inNotes, 'lgNotes'), field('lg.names', inNames, 'lgNames'), autoL);

const goRow = el('div', 'lg-go');
const goBtn = el('button', 'btn pri cr-go', null, { type: 'button' }); goBtn.append(icon('mag'), el('span', null, t('lg.go')));
goBtn.disabled = true; // bật khi /api/long-options trả ready
goRow.append(err, goBtn);
const setupNote = el('p', 'lg-warn', null, { role: 'status' }); setupNote.hidden = true;

const listH = el('div', 'cr-listh'); listH.append(txt('h2', null, 'lg.listH'), el('span', 'cr-count mono'));
const listBox = el('div', 'lg-list');
viewNew.append(h1, sub, setupNote, srcBox, optBox, styBox, moreBox, goRow, listH, listBox);

// ---- nguồn ----
function paintSrc() {
  $$('.lg-segb', seg).forEach((b) => { const on = b.dataset.src === S.src; b.setAttribute('aria-selected', String(on)); b.classList.toggle('on', on); b.tabIndex = on ? 0 : -1; });
  [pathPane, urlPane, upPane].forEach((p) => { p.hidden = p.dataset.pane !== S.src; });
  if (S.src === 'url') paintYt();
}
seg.addEventListener('click', (e) => { const b = e.target.closest('.lg-segb'); if (!b) return; S.src = b.dataset.src; ls.set('lumreels.lg.src', S.src); paintSrc(); err.textContent = ''; });
seg.addEventListener('keydown', (e) => {
  const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!d) return;
  e.preventDefault(); const ks = ['path', 'url', 'upload']; S.src = ks[(ks.indexOf(S.src) + d + 3) % 3]; paintSrc(); $(`.lg-segb[data-src="${S.src}"]`, seg).focus();
});
fileBtn.addEventListener('click', () => inFile.click());
inFile.addEventListener('change', () => { const f = inFile.files[0]; inFile.value = ''; if (!f) return; S.file = f; fileName.textContent = `${f.name} · ${fmtMB(f.size)}`; });

function paintYt(st = S.opts?.ytdlp) {
  clearTimeout(S.ytTimer);
  if (!st) { ytText.textContent = ''; ytBtn.hidden = true; return; }
  const inst = st.install || {};
  if (inst.running) {
    ytText.textContent = t('lg.yt.installing'); ytBtn.hidden = true;
    S.ytTimer = setTimeout(async () => { try { const r = await getJSON('/api/long-ytdlp'); S.opts.ytdlp = { ...r.status, install: r }; } catch { /* bỏ qua */ } paintYt(); }, 2000);
    return;
  }
  if (inst.error && !st.installed) { ytText.textContent = t('lg.yt.fail', { e: I.srv(inst.error) }); ytBtn.hidden = false; ytBtn.textContent = t('lg.yt.install'); return; }
  if (!st.installed) { ytText.textContent = t('lg.yt.none'); ytBtn.hidden = false; ytBtn.textContent = t('lg.yt.install'); return; }
  const old = !st.ok || st.old;
  ytText.textContent = t(old ? 'lg.yt.old' : 'lg.yt.ok', { v: st.version || '?' });
  ytBtn.hidden = !old; ytBtn.textContent = t('lg.yt.update');
}
ytBtn.addEventListener('click', async () => {
  ytBtn.disabled = true;
  try {
    const r = await fetch('/api/long-ytdlp', { method: 'POST' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok && r.status !== 409) throw new Error(j.error || 'HTTP ' + r.status);
    S.opts.ytdlp = { ...(S.opts.ytdlp || {}), install: { running: true } };
  } catch (e) { ytText.textContent = t('lg.yt.fail', { e: I.srv(e.message) }); }
  ytBtn.disabled = false; paintYt();
});

// ---- khung, kiểu ----
function paintRatio() {
  $$('.ratio', ratioRow).forEach((b) => { const on = b.dataset.ratio === S.ratio; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; });
}
ratioRow.addEventListener('click', (e) => { const b = e.target.closest('.ratio'); if (!b) return; S.ratio = b.dataset.ratio; ls.set('lumreels.lg.ratio', S.ratio); paintRatio(); });
ratioRow.addEventListener('keydown', (e) => {
  const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (!d) return;
  e.preventDefault(); S.ratio = RATIOS[(RATIOS.indexOf(S.ratio) + d + RATIOS.length) % RATIOS.length]; ls.set('lumreels.lg.ratio', S.ratio); paintRatio(); $('.ratio.on', ratioRow)?.focus();
});
const SHORT_N = 6;
function paintStyles() {
  if (!styleById(S.style)) S.style = styleById('podcast-trich-doan') ? 'podcast-trich-doan' : S.styles[0]?.id || null;
  let list = S.styles;
  if (!S.allStyles) { const head = list.slice(0, SHORT_N); const cur = styleById(S.style); list = cur && !head.includes(cur) ? [cur, ...head.slice(0, SHORT_N - 1)] : head; }
  styLib.replaceChildren(...list.map((s) => {
    const c = styleCard(s, { on: s.id === S.style, variant: 'pick' });
    return c;
  }));
  styMore.hidden = S.styles.length <= SHORT_N;
  styMore.textContent = t(S.allStyles ? 'lg.styleLess' : 'lg.styleMore') + (S.allStyles ? '' : ` (${S.styles.length})`);
  styMore.setAttribute('aria-expanded', String(S.allStyles));
}
function pickStyle(id) { if (!styleById(id)) return; S.style = id; ls.set('lumreels.lg.style', id); markCards(styLib, id); }
styLib.addEventListener('click', (e) => { const b = e.target.closest('.sty'); if (b) pickStyle(b.dataset.id); });
styLib.addEventListener('dblclick', (e) => {
  const b = e.target.closest('.sty'); const s = b && styleById(b.dataset.id);
  if (s) openStyleDetail(s, { hasClip: true, onUse: (x) => pickStyle(x.id) });
});
styLib.addEventListener('keydown', (e) => {
  const list = $$('.sty', styLib); const i = list.indexOf(document.activeElement); if (i < 0) return;
  if (e.key === 'Enter' && e.shiftKey) { const s = styleById(list[i].dataset.id); if (s) { e.preventDefault(); openStyleDetail(s, { hasClip: true, onUse: (x) => pickStyle(x.id) }); } return; }
  const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (!d) return;
  e.preventDefault(); const n = list[(i + d + list.length) % list.length]; pickStyle(n.dataset.id); n.focus();
});
styMore.addEventListener('click', () => { S.allStyles = !S.allStyles; paintStyles(); });

// ---- gửi ----
function params() {
  const minSec = Math.round(Number(inMin.value)); const maxSec = Math.round(Number(inMax.value));
  ls.set('lumreels.lg.lang', selLang.value); ls.set('lumreels.lg.count', Number(inCount.value)); ls.set('lumreels.lg.min', minSec); ls.set('lumreels.lg.max', maxSec);
  return {
    lang: selLang.value, count: Math.round(Number(inCount.value)) || 12, minSec, maxSec, style: S.style, ratio: S.ratio,
    sourceCaptions: capsChk.checked ? 'yes' : 'no', content: inNotes.value.trim(), names: inNames.value.trim(),
    auto: autoChk.checked ? Math.max(1, Math.round(Number(autoN.value)) || 3) : 0,
  };
}
function setSending(on, label) { S.sending = on; goBtn.disabled = on || !S.opts?.ready; $('span', goBtn).textContent = label || t('lg.go'); }
const FORM_CTL = { path: inPath, url: inUrl, file: fileBtn, min: inMin, max: inMax, count: inCount };
clearOnEdit(inPath, inUrl, inMin, inMax, inCount);
inFile.addEventListener('change', () => fieldErr(fileBtn, ''));
function showFormErr(field, msg) {
  Object.values(FORM_CTL).forEach((c) => fieldErr(c, '', { focus: false }));
  const c = FORM_CTL[field];
  if (c) fieldErr(c, msg); else err.textContent = msg;
}
goBtn.addEventListener('click', async () => {
  err.textContent = '';
  Object.values(FORM_CTL).forEach((c) => fieldErr(c, '', { focus: false }));
  const path0 = inPath.value.trim().replace(/^"(.*)"$/, '$1');
  const bad = checkLongForm({ src: S.src, path: path0, url: inUrl.value, file: S.file, min: inMin.value, max: inMax.value, count: inCount.value });
  if (bad) { showFormErr(bad.field, t(bad.key)); return; }
  const body = params();
  if (S.src === 'path') body.path = path0;
  else if (S.src === 'url') body.url = inUrl.value.trim();
  if (S.src !== 'upload') {
    setSending(true, t('lg.sending'));
    try { const v = await postJSON('/api/longs', body); setSending(false); openLong(v.id, v); } catch (e) { setSending(false); showFormErr(serverErrField(e.message, S.src), I.srv(e.message)); }
    return;
  }
  const fd = new FormData();
  for (const [k, v] of Object.entries(body)) fd.append(k, String(v));
  fd.append('video', S.file, S.file.name);
  setSending(true, t('lg.uploading', { p: 0 }));
  const xhr = new XMLHttpRequest();
  xhr.open('POST', '/api/longs');
  xhr.upload.onprogress = (e) => { if (e.lengthComputable) $('span', goBtn).textContent = t('lg.uploading', { p: Math.round((e.loaded / e.total) * 100) }); };
  xhr.onload = () => {
    setSending(false);
    let j = {}; try { j = JSON.parse(xhr.responseText); } catch { /* bỏ qua */ }
    if (xhr.status !== 202) { showFormErr(serverErrField(j.error, 'upload'), j.error ? I.srv(j.error) : t('err.status', { s: xhr.status })); return; }
    S.file = null; fileName.textContent = ''; openLong(j.id, j);
  };
  xhr.onerror = () => { setSending(false); showFormErr('file', t('ed.uploadCut')); };
  xhr.send(fd);
});

// ---- danh sách hồ sơ ----
async function loadList() {
  try { S.list = await getJSON('/api/longs'); } catch { S.list = []; }
  paintList();
}
// trạng thái hiện: lần dựng có reel lỗi → "một phần" (vàng), không reel nào xong → "lỗi hết" (đỏ)
function stOf(status, result) { return status === 'done' && result === 'partial' ? 'partial' : status === 'error' && result === 'failed' ? 'failed' : status; }
function stPill(status, result) {
  const k = stOf(status, result);
  const cls = k === 'done' || k === 'ready' ? 'done' : k === 'error' || k === 'failed' ? 'error' : k === 'partial' ? 'warn' : 'run';
  return el('span', 'st ' + cls, t('lg.st.' + k) === 'lg.st.' + k ? k : t('lg.st.' + k));
}
function paintList() {
  const list = S.list || [];
  $('.cr-count', listH).textContent = list.length ? String(list.length) : '';
  listBox.replaceChildren(...(list.length ? list.map((x) => {
    const a = el('a', 'lg-item', null, { href: `#long/${encodeURIComponent(x.id)}`, 'data-id': x.id });
    const m = el('span', 'm');
    m.append(el('b', null, x.source?.name || x.id), el('span', 's', t('lg.dur', { d: x.source?.duration ? fmtDur(x.source.duration) : '–', n: x.candidates || 0, r: x.reels || 0 })));
    a.append(icon('film'), m, stPill(x.status, x.result));
    return a;
  }) : [txt('p', 'cr-empty', 'lg.listEmpty')]));
}
listBox.addEventListener('click', (e) => { const a = e.target.closest('.lg-item'); if (!a) return; e.preventDefault(); openLong(a.dataset.id); });

// ---- một hồ sơ ----
const oneHead = el('div', 'lg-head');
const backBtn = el('button', 'cr-link lg-backb', null, { type: 'button' }); backBtn.append(icon('back'), txt('span', null, 'lg.back'));
const oneTitle = el('h1', 'lg-title');
const oneMeta = el('p', 'cr-sub lg-meta');
oneHead.append(backBtn, oneTitle, oneMeta);
const progBox = el('section', 'lg-card lg-prog');
const stageList = el('ol', 'lg-stages');
const progBar = el('div', 'cr-bar'); progBar.append(el('i'));
const progNote = el('p', 'lg-note', null, { role: 'status', 'aria-live': 'polite' });
const progErr = el('p', 'err', null, { role: 'alert' });
const progAct = el('div', 'cr-bact');
const bStop = txt('button', 'btn ghost sm', 'lg.stop', { type: 'button' });
const bResume = txt('button', 'btn pri sm', 'lg.resume', { type: 'button' });
const bLog = el('details', 'lg-log'); const bLogS = txt('summary', null, 'lg.log'); const bLogP = el('pre', 'mono'); bLog.append(bLogS, bLogP);
progAct.append(bStop, bResume);
progBox.append(stageList, progBar, progNote, progErr, progAct);
const tools = el('section', 'lg-tools');
const pickedLbl = el('span', 'lg-picked mono', null, { role: 'status', 'aria-live': 'polite' });
const allStyleSel = el('select', 'ed-in lg-allsty', null, { 'aria-label': t('lg.style') });
const bBuild = el('button', 'btn pri', null, { type: 'button' });
const topN = el('input', 'ed-in mono lg-topn', null, { type: 'number', min: '1', max: '40', step: '1', value: '3', 'aria-label': t('lg.autoN') });
const bTop = el('button', 'btn ghost', null, { type: 'button' });
const topWrap = el('span', 'lg-topw'); topWrap.append(topN, bTop);
const bFind = txt('button', 'btn ghost', 'lg.findMore', { type: 'button' });
// màn hẹp: thanh dính chỉ còn "đã chọn" + Dựng + nút mở thêm (≤ ~70 px); mở ra thì hết dính để không che danh sách
const bMore = el('button', 'btn ghost lg-tmore', null, { type: 'button', 'aria-expanded': 'false', 'aria-controls': 'lgToolsMore' });
bMore.append(txt('span', null, 'lg.moreTools'));
const toolsMore = el('div', 'lg-tmorebox', null, { id: 'lgToolsMore' });
toolsMore.append(allStyleSel, topWrap, bFind);
tools.append(pickedLbl, bBuild, bMore, toolsMore);
bMore.addEventListener('click', () => { const on = !tools.classList.contains('open'); tools.classList.toggle('open', on); bMore.setAttribute('aria-expanded', String(on)); });
const usageLine = el('p', 'lg-usage mono');
const fallbackNote = el('p', 'lg-warn', null, { role: 'status' }); fallbackNote.hidden = true;
const player = el('div', 'lg-player'); player.hidden = true;
const vid = el('video', null, null, { controls: true, playsinline: true, preload: 'metadata' });
player.append(vid);
const candBox = el('div', 'lg-cands');
const addBox = el('details', 'lg-add');
const addSum = txt('summary', null, 'lg.add');
const addFrom = el('input', 'ed-in mono', null, { type: 'text', inputmode: 'numeric', placeholder: '12:30', id: 'lgAddFrom' });
const addTo = el('input', 'ed-in mono', null, { type: 'text', inputmode: 'numeric', placeholder: '13:15', id: 'lgAddTo' });
const addGo = txt('button', 'btn ghost sm', 'lg.addGo', { type: 'button' });
const addRow = el('div', 'lg-row');
const af = el('label', 'lg-lab', t('lg.addFrom'), { for: 'lgAddFrom' }); af.dataset.i18n = 'lg.addFrom';
const at = el('label', 'lg-lab', t('lg.addTo'), { for: 'lgAddTo' }); at.dataset.i18n = 'lg.addTo';
addRow.append(af, addFrom, at, addTo, addGo);
addBox.append(addSum, addRow);
const oneFoot = el('div', 'cr-bact lg-foot');
const bDel = txt('button', 'btn ghost sm danger', 'lg.delete', { type: 'button' });
oneFoot.append(bDel, bLog);
const oneErr = el('p', 'err', null, { role: 'alert' });
viewOne.append(oneHead, progBox, oneErr, fallbackNote, tools, usageLine, player, candBox, addBox, oneFoot);

backBtn.addEventListener('click', () => { location.hash = '#long'; });
function openLong(id, v) {
  if (!/^L\d{12}-[0-9a-f]{4}$/.test(String(id))) return;
  if (S.id !== id) { S.open.clear(); S.words.clear(); vid.removeAttribute('src'); player.hidden = true; }
  S.id = id; if (v) S.v = v;
  if (location.hash !== `#long/${id}`) history.replaceState(null, '', `#long/${id}`);
  viewNew.hidden = true; viewOne.hidden = false;
  if (v) paintOne(); poll();
  root.scrollIntoView?.({ block: 'start' });
}
function closeLong() {
  clearTimeout(S.timer); S.id = null; S.v = null;
  viewOne.hidden = true; viewNew.hidden = false; vid.pause();
  loadList();
}
async function poll() {
  clearTimeout(S.timer);
  const id = S.id; if (!id) return;
  try { const v = await getJSON(`/api/longs/${encodeURIComponent(id)}`); if (S.id !== id) return; S.v = v; paintOne(); oneErr.textContent = ''; }
  catch (e) { if (S.id !== id) return; if (e.status === 404) { closeLong(); return; } oneErr.textContent = I.srv(e.message); }
  if (S.id === id && !root.hidden && (BUSY.includes(S.v?.status) || (S.v?.candidates || []).some((c) => ['queued', 'building'].includes(reelSt(c.reel))))) S.timer = setTimeout(poll, 1500);
}

const STAGES = ['download', 'preview', 'transcribe', 'visual', 'select'];
function paintOne() {
  const v = S.v; if (!v) return;
  const busy = BUSY.includes(v.status);
  oneTitle.textContent = v.source?.title || v.source?.name || v.id;
  const meta = [v.source?.duration ? fmtDur(v.source.duration) : null, v.source?.width ? `${v.source.width}×${v.source.height}` : null, v.lang?.detected ? v.lang.detected.toUpperCase() : null].filter(Boolean).join(' · ');
  oneMeta.replaceChildren(stPill(v.status, v.build?.result), document.createTextNode(meta ? ' ' + meta : ''));
  // tiến độ quét
  const scanning = ['queued', 'downloading', 'scanning', 'selecting'].includes(v.status) || ((v.status === 'interrupted' || v.status === 'error') && !v.candidates?.length);
  progBox.hidden = !scanning && v.status !== 'building';
  const st = v.stages || {};
  stageList.replaceChildren(...STAGES.filter((k) => k !== 'download' || v.source?.url).map((k, idx) => {
    const s = st[k] || {}; const cur = v.stage === k && busy;
    const li = el('li', s.done ? 'done' : cur ? 'on' : '');
    li.append(el('i', 'n', s.done ? '✓' : String(idx + 1)), el('span', null, t('lg.stage.' + k)));
    if (s.done && s.seconds) li.append(el('small', 'mono', fmtDur(s.seconds)));
    else if (k === 'transcribe' && s.blocks && !s.done) li.append(el('small', 'mono', `${s.blocksDone || 0}/${s.blocks}`));
    else if (k === 'visual' && s.pct != null && !s.done) li.append(el('small', 'mono', `${s.pct}%`));
    if (cur) li.setAttribute('aria-current', 'step');
    return li;
  }));
  if (v.status === 'building') stageList.replaceChildren();
  const pct = v.status === 'building' ? buildPct(v) : Number(v.pct) || 0;
  $('i', progBar).style.transform = `scaleX(${Math.max(0, Math.min(100, pct)) / 100})`;
  progNote.textContent = [busy ? (v.stage ? t('lg.stage.' + v.stage) === 'lg.stage.' + v.stage ? '' : t('lg.stage.' + v.stage) : '') : '', I.srv(v.note || ''), busy && v.status !== 'building' ? t('lg.scanWait') : ''].filter(Boolean).join(' · ');
  progErr.textContent = v.status === 'error' ? I.srv(v.error || '') : '';
  bStop.hidden = !busy; bResume.hidden = !(v.status === 'interrupted' || v.status === 'error');
  bLogP.textContent = (v.log || []).join('\n');
  // ứng viên
  const cands = v.candidates || [];
  const review = cands.length > 0 || v.status === 'ready';
  tools.hidden = !review; addBox.hidden = !review; usageLine.hidden = !review;
  const picked = cands.filter((c) => c.picked && c.reel?.status !== 'done');
  pickedLbl.textContent = t('lg.picked', { n: cands.filter((c) => c.picked).length, m: cands.length });
  const can = !busy;
  bBuild.disabled = !can || !picked.length; bBuild.textContent = t('lg.buildPicked', { n: picked.length });
  const left = cands.filter((c) => c.reel?.status !== 'done').length;
  topN.max = String(Math.max(1, Math.min(40, left))); if (Number(topN.value) > left && left) topN.value = String(left);
  bTop.disabled = !can || !left; bTop.textContent = t('lg.buildTop', { n: Math.max(1, Number(topN.value) || 1) });
  bFind.disabled = !can; addGo.disabled = !can;
  if (allStyleSel.options.length !== S.styles.length || allStyleSel.dataset.lang !== I.lang) {
    allStyleSel.replaceChildren(...S.styles.map((s) => el('option', null, styleName(s), { value: s.id })));
    allStyleSel.dataset.lang = I.lang;
  }
  if (S.buildStyleFor !== v.id) { S.buildStyleFor = v.id; S.buildStyle = v.params?.style || ''; }
  allStyleSel.value = S.buildStyle || v.params?.style || '';
  const fb = !!(v.llmFallback || v.usage?.fallback);
  fallbackNote.hidden = !fb; fallbackNote.textContent = fb ? t('lg.apiFallback') : '';
  const u = v.usageTotal || v.usage;
  usageLine.textContent = u ? t('lg.tokens', { c: u.calls, i: fmtNum(u.inputTokens), o: fmtNum(u.outputTokens) }) + (u.costUSD != null ? t('lg.usd', { u: Number(u.costUSD).toFixed(2) }) : '') : '';
  if (v.links?.preview && vid.dataset.src !== v.links.preview) { const p = safeUrl(v.links.preview); if (p) { vid.dataset.src = p; vid.src = p; } }
  paintCands(cands, v);
}
function buildPct(v) {
  const ids = (v.build?.queue || []).concat(v.build?.done || [], v.build?.failed || []);
  const cs = (v.candidates || []).filter((c) => ids.includes(c.id));
  if (!cs.length) return 0;
  const sum = cs.reduce((a, c) => { const st = reelSt(c.reel); return a + (st === 'done' || st === 'error' ? 1 : st === 'building' ? reelFrac(c.reel) : 0); }, 0);
  return (sum / cs.length) * 100;
}
const reelSt = (r) => (['cutting', 'running'].includes(r?.status) ? 'building' : r?.status || null);
const reelFrac = (r) => (r.stepTotal ? Math.min(1, ((r.stepIndex || 0) + (r.pct || 0) / 100) / r.stepTotal) : 0);

function paintCands(cands, v) {
  // đang mở ô chọn trong 1 thẻ (vẽ lại 1,5 s/lần lúc dựng sẽ đóng nó) → để lượt sau
  const ae = document.activeElement;
  if (ae && candBox.contains(ae) && ae.tagName === 'SELECT' && candBox.childElementCount) return;
  const focusId = document.activeElement?.closest?.('.lg-c')?.dataset.id;
  const focusSel = focusId && document.activeElement?.dataset?.k;
  if (!cands.length) { candBox.replaceChildren(...(v.status === 'ready' ? [txt('p', 'cr-empty', 'lg.noCands')] : [])); return; }
  candBox.replaceChildren(...cands.map((c) => candCard(c, v)));
  if (focusId && focusSel) $(`.lg-c[data-id="${focusId}"] [data-k="${focusSel}"]`, candBox)?.focus();
  if (S.refocus) { $(`.lg-c[data-id="${S.refocus.id}"] ${S.refocus.sel}`, candBox)?.focus(); S.refocus = null; }
}
function treatBadges(c) {
  const e = c.effective || c.treat || {}; const box = el('span', 'lg-badges');
  for (const k of ['reframe', 'captions', 'graphics', 'cut']) if (e[k]) box.append(el('span', 'pill' + (c.override?.[k] ? ' acc' : ''), t(`lg.v.${k}.${e[k]}`)));
  return box;
}
function candCard(c, v) {
  const busy = BUSY.includes(v.status);
  const card = el('article', 'lg-c' + (c.picked ? ' on' : ''), null, { 'data-id': c.id, 'aria-labelledby': `lgT-${c.id}` });
  const th = el('button', 'lg-th', null, { type: 'button', 'data-k': 'play', 'aria-label': t('lg.play') + ': ' + (c.title || c.id) });
  const img = safeUrl(c.thumb);
  if (img) th.style.backgroundImage = `url("${img}")`;
  th.append(icon('play'), el('span', 'd mono', fmtDur(c.seconds || c.end - c.start)));
  const body = el('div', 'lg-cb');
  const top = el('div', 'lg-ct');
  if (c.score != null || c.pre != null) top.append(el('span', 'lg-score mono', null, { title: t('lg.score', { s: c.score ?? c.pre }) }));
  if (top.firstChild) top.firstChild.textContent = String(c.score ?? c.pre);
  top.append(el('span', 'lg-rank mono', c.origin === 'manual' ? t('lg.manual') : t('lg.rank', { n: c.rank })), el('span', 'lg-time mono', `${fmtDur(c.start)}–${fmtDur(c.end)}`));
  const title = el('h3', null, c.title || c.id, { id: `lgT-${c.id}` });
  body.append(top, title);
  if (c.hook) body.append(el('p', 'lg-hook', `“${c.hook}”`));
  if (c.why) body.append(el('p', 'lg-why', c.why));
  const tb = treatBadges(c);
  const whyTr = (c.treat?.why || []).map((w) => t('lg.why.' + w)).filter((x) => !x.startsWith('lg.why.'));
  if (whyTr.length) tb.title = whyTr.join(', ');
  body.append(tb);
  const warns = [...(c.warnings || []), ...(c.treat?.multi ? ['multi'] : [])];
  if (warns.length) { const ul = el('ul', 'lg-warns'); warns.forEach((w) => { const li = el('li'); li.append(icon('warn'), el('span', null, t('lg.w.' + w))); ul.append(li); }); body.append(ul); }
  // hàng điều khiển
  const ctl = el('div', 'lg-ctl');
  const pk = el('label', 'ed-check lg-pk');
  const cb = el('input', null, null, { type: 'checkbox', 'data-k': 'picked' }); cb.checked = !!c.picked; cb.disabled = busy || c.reel?.status === 'done';
  pk.append(cb, el('span', null, t('lg.pickOne')));
  const sel = el('select', 'ed-in lg-sty', null, { 'data-k': 'style', 'aria-label': t('lg.styleOne') });
  sel.append(el('option', null, t('lg.styleSame'), { value: '' }), ...S.styles.map((s) => el('option', null, styleName(s), { value: s.id })));
  sel.value = c.style || ''; sel.disabled = busy;
  const nud = el('span', 'lg-nudge', null, { role: 'group' });
  const nb = (k, ic, label) => { const b = el('button', 'ib', null, { type: 'button', 'data-k': k, 'aria-label': t(label), title: t(label) }); b.append(icon(ic)); b.disabled = busy; return b; };
  nud.append(el('span', 'lg-lab', t('lg.inLbl')), nb('in-1', 'left', 'lg.inEarlier'), nb('in+1', 'right', 'lg.inLater'), el('span', 'lg-lab', t('lg.outLbl')), nb('out-1', 'left', 'lg.outEarlier'), nb('out+1', 'right', 'lg.outLater'));
  ctl.append(pk, sel, nud);
  body.append(ctl);
  // cách xử lý (ghi đè)
  const det = el('details', 'lg-treat');
  if (S.open.has(c.id + ':t')) det.open = true;
  det.append(el('summary', null, t('lg.treatH')));
  const tg = el('div', 'lg-tgrid');
  for (const [k, vals] of Object.entries(TREAT_UI)) {
    const s = el('select', 'ed-in', null, { 'data-k': 'ov-' + k, 'aria-label': t('lg.tr.' + k) });
    s.append(el('option', null, `${t('lg.auto2')} (${t(`lg.v.${k}.${c.treat?.[k] || vals[0]}`)})`, { value: 'auto' }), ...vals.map((x) => el('option', null, t(`lg.v.${k}.${x}`), { value: x })));
    s.value = c.override?.[k] || 'auto'; s.disabled = busy;
    const f = el('label', 'lg-tf'); f.append(el('span', 'lg-lab', t('lg.tr.' + k)), s); tg.append(f);
  }
  det.append(tg);
  det.addEventListener('toggle', () => { if (det.open) S.open.add(c.id + ':t'); else S.open.delete(c.id + ':t'); });
  body.append(det);
  // lời trong đoạn
  const wd = el('details', 'lg-words');
  if (S.open.has(c.id + ':w')) wd.open = true;
  wd.append(el('summary', null, t('lg.words')));
  const wb = el('div', 'lg-wtext'); wd.append(wb);
  const fill = () => { const w = S.words.get(c.id); if (w && w.key === `${c.start}-${c.end}`) paintWords(wb, w.sents, c); else loadWords(c, wb); };
  if (wd.open) fill();
  wd.addEventListener('toggle', () => { if (wd.open) { S.open.add(c.id + ':w'); fill(); } else S.open.delete(c.id + ':w'); });
  body.append(wd);
  // reel
  const r = { ...(c.reel || {}), status: reelSt(c.reel) };
  if (r.status) {
    const rr = el('div', 'lg-reel');
    const pct = r.status === 'building' ? Math.round(reelFrac(r) * 100) : 0;
    const label = r.status === 'building' ? t('lg.reel.building', { p: pct }) : t('lg.reel.' + r.status) === 'lg.reel.' + r.status ? r.status : t('lg.reel.' + r.status);
    rr.append(el('span', 'st ' + (r.status === 'done' ? 'done' : r.status === 'error' ? 'error' : 'run'), label));
    if (r.status === 'building') { const bar = el('div', 'cr-bar'); const i = el('i'); i.style.transform = `scaleX(${pct / 100})`; bar.append(i); rr.append(bar); }
    if (r.status === 'done' && r.studio && /^#\/edit\/[\w-]+$/.test(r.studio)) { const a = el('a', 'btn pri sm', null, { href: r.studio, 'data-k': 'studio' }); a.append(icon('film'), el('span', null, t('lg.openStudio'))); rr.append(a); }
    if (r.error) rr.append(el('span', 'err', I.srv(r.error)));
    if (r.editId) rr.append(el('button', 'log-btn', t('lg.log'), { type: 'button', 'data-log-kind': 'edit', 'data-log-id': r.editId }));
    body.append(rr);
  }
  if (c.origin === 'manual' && !r.editId) { const d = el('button', 'cr-link lg-delc', t('lg.del'), { type: 'button', 'data-k': 'del' }); d.disabled = busy; body.append(d); }
  card.append(th, body);
  return card;
}
async function loadWords(c, box) {
  try {
    const r = await getJSON(`/api/longs/${encodeURIComponent(S.id)}/transcript?from=${Math.max(0, c.start - 15)}&to=${c.end + 15}`);
    S.words.set(c.id, { key: `${c.start}-${c.end}`, sents: r.sentences || [] });
    paintWords(box, r.sentences || [], c);
  } catch (e) { box.textContent = I.srv(e.message); }
}
function paintWords(box, sents, c) {
  const [a, b] = c.sent || [-1, -1];
  const busy = BUSY.includes(S.v?.status);
  box.replaceChildren(el('p', 'lg-hint', t('lg.wordsHint')), ...sents.map((s) => {
    const inside = s.id >= a && s.id <= b;
    const row = el('div', 'lg-sr' + (inside ? ' in' : '') + (s.id === a ? ' first' : '') + (s.id === b ? ' last' : ''));
    const p = el('button', 'lg-s', null, { type: 'button', 'data-s': String(s.s) });
    p.append(el('span', 'mono', fmtDur(s.s)), el('span', null, s.text));
    const bi = el('button', 'lg-sb', t('lg.sIn'), { type: 'button', 'data-k': 'sin', 'data-id': String(s.id), 'aria-label': t('lg.sInA') + ' ' + fmtDur(s.s), title: t('lg.sInA') });
    const bo = el('button', 'lg-sb', t('lg.sOut'), { type: 'button', 'data-k': 'sout', 'data-id': String(s.id), 'aria-label': t('lg.sOutA') + ' ' + fmtDur(s.s), title: t('lg.sOutA') });
    bi.disabled = busy || s.id === a || s.id > b; bo.disabled = busy || s.id === b || s.id < a;
    row.append(p, bi, bo);
    return row;
  }));
}

// ---- thao tác trên thẻ ----
async function patch(cid, body) {
  try {
    const r = await fetch(`/api/longs/${encodeURIComponent(S.id)}/candidates/${encodeURIComponent(cid)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
    S.words.delete(cid);
  } catch (e) { oneErr.textContent = I.srv(e.message); }
  poll();
}
function playRange(c) {
  if (!vid.src) return;
  player.hidden = false;
  S.playEnd = c.end;
  try { vid.currentTime = c.start; } catch { /* bỏ qua */ }
  vid.play().catch(() => {});
  player.scrollIntoView({ block: 'nearest', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
vid.addEventListener('timeupdate', () => { if (S.playEnd != null && vid.currentTime >= S.playEnd) { vid.pause(); S.playEnd = null; } });
vid.addEventListener('seeking', () => { if (S.playEnd != null && Math.abs(vid.currentTime - S.playEnd) > 600) S.playEnd = null; });
candBox.addEventListener('click', (e) => {
  const card = e.target.closest('.lg-c'); if (!card) return;
  const c = (S.v?.candidates || []).find((x) => x.id === card.dataset.id); if (!c) return;
  const s = e.target.closest('.lg-s');
  if (s) { if (!vid.src) return; player.hidden = false; S.playEnd = null; vid.currentTime = Number(s.dataset.s) || 0; vid.play().catch(() => {}); return; }
  const k = e.target.closest('[data-k]')?.dataset.k; if (!k) return;
  if (k === 'play') playRange(c);
  else if (k === 'studio') { try { sessionStorage.setItem('lumreels.back', 'long:' + S.id); } catch { /* bỏ qua */ } }
  else if (k === 'sin' || k === 'sout') { const sid = Number(e.target.closest('[data-id]').dataset.id); const [a, b] = c.sent; patch(c.id, { sent: k === 'sin' ? [sid, b] : [a, sid] }); }
  else if (/^(in|out)[+-]1$/.test(k)) { const [, side, sign] = /^(in|out)([+-])1$/.exec(k); patch(c.id, { nudge: { [side]: sign === '+' ? 1 : -1 } }); }
  else if (k === 'del') {
    fetch(`/api/longs/${encodeURIComponent(S.id)}/candidates/${encodeURIComponent(c.id)}`, { method: 'DELETE' })
      .then(async (r) => { if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'HTTP ' + r.status); })
      .catch((x) => { oneErr.textContent = I.srv(x.message); }).finally(poll);
  }
});
candBox.addEventListener('change', (e) => {
  const card = e.target.closest('.lg-c'); const k = e.target.dataset.k; if (!card || !k) return;
  const refocus = e.target.tagName === 'SELECT' ? `[data-k="${k}"]` : null;
  if (refocus) { e.target.blur(); S.refocus = { id: card.dataset.id, sel: refocus }; }
  if (k === 'picked') patch(card.dataset.id, { picked: e.target.checked });
  else if (k === 'style') patch(card.dataset.id, { style: e.target.value || null });
  else if (k.startsWith('ov-')) patch(card.dataset.id, { override: { [k.slice(3)]: e.target.value } });
});

async function act(path, body, btn) {
  if (btn) btn.disabled = true; oneErr.textContent = '';
  try { await postJSON(`/api/longs/${encodeURIComponent(S.id)}/${path}`, body || {}); } catch (e) { oneErr.textContent = I.srv(e.message); }
  if (btn) btn.disabled = false;
  poll();
}
bStop.addEventListener('click', () => act('cancel', {}, bStop));
bResume.addEventListener('click', () => act('resume', {}, bResume));
bBuild.addEventListener('click', () => act('build', styleBody(), bBuild));
topN.addEventListener('input', () => { bTop.textContent = t('lg.buildTop', { n: Math.max(1, Number(topN.value) || 1) }); });
bTop.addEventListener('click', () => { const n = Math.max(1, Math.min(40, Math.round(Number(topN.value)) || 3)); act('build', { top: n, ...styleBody() }, bTop); });
bFind.addEventListener('click', () => {
  const ins = prompt(t('lg.findAsk'), '');
  if (ins === null) return;
  act('find', ins.trim() ? { instruction: ins.trim().slice(0, 500) } : {}, bFind);
});
// kiểu chung cho lần dựng này (đoạn đã chọn kiểu riêng giữ kiểu riêng)
allStyleSel.addEventListener('change', () => { S.buildStyle = allStyleSel.value; });
const styleBody = () => (S.buildStyle && S.buildStyle !== S.v?.params?.style ? { style: S.buildStyle } : {});
clearOnEdit(addFrom, addTo);
addGo.addEventListener('click', async () => {
  fieldErr(addFrom, '', { focus: false }); fieldErr(addTo, '', { focus: false });
  const bad = checkAddRange(addFrom.value, addTo.value);
  if (bad) { fieldErr(bad.field === 'from' ? addFrom : addTo, t(bad.key)); return; }
  addGo.disabled = true; oneErr.textContent = '';
  try {
    await postJSON(`/api/longs/${encodeURIComponent(S.id)}/candidates`, { start: parseT(addFrom.value), end: parseT(addTo.value) });
    addFrom.value = ''; addTo.value = ''; addBox.open = false;
  } catch (e) { fieldErr(addTo, I.srv(e.message)); }
  addGo.disabled = false; poll();
});
bDel.addEventListener('click', async () => {
  if (!confirm(t('lg.confirmDel'))) return;
  try {
    const r = await fetch(`/api/longs/${encodeURIComponent(S.id)}`, { method: 'DELETE' });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'HTTP ' + r.status);
    location.hash = '#long';
  } catch (e) { oneErr.textContent = I.srv(e.message); }
});

// ---- nạp / định tuyến trong tab ----
async function init() {
  try { S.opts = await getJSON('/api/long-options'); } catch { S.noServer = true; setupNote.hidden = false; setupNote.textContent = t('ed.noServer'); return; }
  try { const o = await getJSON('/api/edit-options'); S.styles = o.styles || []; } catch { S.styles = []; }
  setupNote.hidden = !!S.opts.ready; setupNote.textContent = S.opts.ready ? '' : t('lg.notReady');
  setSending(false);
  paintSrc(); paintRatio(); paintStyles(); loadList();
}
function route() {
  if (root.hidden) return;
  const m = /^#long\/(L\d{12}-[0-9a-f]{4})$/.exec(location.hash);
  if (m) openLong(m[1]); else if (S.id) closeLong();
}
window.addEventListener('hashchange', route);
window.addEventListener('lumreels:tab', (e) => {
  if (e.detail?.tab !== 'long') { clearTimeout(S.timer); vid.pause(); return; }
  if (!S.opts && !S.noServer) init().then(route); else { route(); if (!S.id) loadList(); else poll(); }
});
window.addEventListener('lumreels:packs', async () => { try { const o = await getJSON('/api/edit-options'); S.styles = o.styles || []; paintStyles(); } catch { /* bỏ qua */ } });
window.addEventListener('lumreels:lang', () => {
  inPath.placeholder = t('lg.pathPh'); inUrl.placeholder = t('lg.urlPh'); inNotes.placeholder = t('lg.notesPh'); inNames.placeholder = t('lg.namesPh');
  autoN.setAttribute('aria-label', t('lg.autoN')); topN.setAttribute('aria-label', t('lg.autoN')); allStyleSel.setAttribute('aria-label', t('lg.style'));
  inMin.setAttribute('aria-label', t('lg.lenFrom')); inMax.setAttribute('aria-label', t('lg.lenTo'));
  if (!S.opts) return;
  setupNote.textContent = S.opts.ready ? '' : t('lg.notReady');
  if (!S.sending) $('span', goBtn).textContent = t('lg.go');
  paintYt(); paintStyles(); if (S.list) paintList(); if (S.v) paintOne();
});
// create.js chạy trước (module theo thứ tự): tab đã mở sẵn lúc tải trang → tự nạp
if (!root.hidden) window.dispatchEvent(new CustomEvent('lumreels:tab', { detail: { tab: 'long' } }));
