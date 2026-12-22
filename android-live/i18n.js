'use strict';

// Interface text in every language the plugin supports, shared by the pages (window.AndroidLiveI18n)
// and the Node worker (require). The language always comes from the host; other languages get English.
//
// Each row is one text: Traditional Chinese (as written in the code, and used as the key),
// Simplified Chinese, English, Japanese, Korean. {0}, {1}... are filled in by t().
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AndroidLiveI18n = api;
})(globalThis, function () {
  const LOCALES = ['zh-TW', 'zh-CN', 'en', 'ja', 'ko'];

  const ROWS = [
    // Task page
    ['Android 真機', 'Android 真机', 'Android phone', 'Android 実機', 'Android 실제 기기'],
    ['正在啟動 60fps 硬體串流…', '正在启动 60fps 硬件串流…', 'Starting the 60 fps stream…', '60fps ストリームを開始しています…', '60fps 스트림을 시작하는 중…'],
    ['正在連接本機 scrcpy 引擎', '正在连接本机 scrcpy 引擎', 'Connecting to scrcpy on this computer', 'このパソコンの scrcpy に接続しています', '이 컴퓨터의 scrcpy에 연결하는 중'],
    ['重新連接', '重新连接', 'Reconnect', '再接続', '다시 연결'],
    ['連接背景服務超時', '连接后台服务超时', 'The background service did not respond in time', 'バックグラウンドサービスの応答がタイムアウトしました', '백그라운드 서비스가 제시간에 응답하지 않았습니다'],
    ['啟動失敗', '启动失败', 'Could not start', '開始できませんでした', '시작하지 못했습니다'],
    ['未取得串流位址', '没有取得串流地址', 'No stream address was returned', 'ストリームのアドレスを取得できませんでした', '스트림 주소를 받지 못했습니다'],
    ['無法啟動即時串流', '无法启动实时串流', 'Could not start the live view', 'ライブ表示を開始できませんでした', '실시간 화면을 시작할 수 없습니다'],

    // Viewer: top bar and stage
    ['正在連線…', '正在连接…', 'Connecting…', '接続中…', '연결 중…'],
    ['多機畫面', '多机画面', 'All phones', '複数台表示', '여러 대 보기'],
    ['● 錄影 00:00', '● 录屏 00:00', '● REC 00:00', '● 録画 00:00', '● 녹화 00:00'],
    ['H.264 連線中', 'H.264 连接中', 'H.264 connecting', 'H.264 接続中', 'H.264 연결 중'],
    ['手機螢幕', '手机屏幕', 'Phone screen', 'スマホの画面', '휴대폰 화면'],
    ['背景畫面', '后台画面', 'Background screen', 'バックグラウンド画面', '백그라운드 화면'],
    ['放開就傳到手機', '松开就传到手机', 'Drop to send to the phone', 'ドロップしてスマホに送信', '놓으면 휴대폰으로 전송'],
    ['APK 會直接安裝，其他檔案放進手機的 Download 資料夾', 'APK 会直接安装，其他文件放进手机的 Download 文件夹', 'APKs are installed; other files go to the phone’s Download folder', 'APK はそのままインストール、その他のファイルはスマホの Download フォルダに入ります', 'APK는 바로 설치되고, 다른 파일은 휴대폰의 Download 폴더로 들어갑니다'],
    ['正在連接 scrcpy 60fps 視訊流…', '正在连接 scrcpy 60fps 视频流…', 'Connecting to the 60 fps video stream…', '60fps 映像ストリームに接続しています…', '60fps 영상 스트림에 연결하는 중…'],
    ['硬體 H.264 解碼初始化中', '正在初始化硬件 H.264 解码', 'Preparing hardware H.264 decoding', 'ハードウェア H.264 デコードを準備しています', '하드웨어 H.264 디코딩 준비 중'],
    ['用 Wi-Fi 連線手機…', '用 Wi-Fi 连接手机…', 'Connect a phone over Wi-Fi…', 'Wi-Fi でスマホに接続…', 'Wi-Fi로 휴대폰 연결…'],
    ['選擇 Android 裝置', '选择 Android 设备', 'Choose an Android device', 'Android デバイスを選択', 'Android 기기 선택'],
    ['手機名稱', '手机名称', 'Phone name', 'スマホの名前', '휴대폰 이름'],
    ['重新命名這支手機', '重命名这台手机', 'Rename this phone', 'このスマホの名前を変更', '이 휴대폰 이름 바꾸기'],
    ['SIM 卡與電話號碼', 'SIM 卡与电话号码', 'SIM cards and phone numbers', 'SIM カードと電話番号', 'SIM 카드 및 전화번호'],
    ['停止錄影並存到桌面', '停止录屏并存到桌面', 'Stop recording and save to the desktop', '録画を停止してデスクトップに保存', '녹화를 중지하고 바탕화면에 저장'],
    ['同時看多支手機', '同时看多台手机', 'View several phones at once', '複数のスマホを同時に表示', '여러 휴대폰 동시에 보기'],
    ['旋轉畫面', '旋转画面', 'Rotate the screen', '画面を回転', '화면 회전'],
    ['刷新畫面', '刷新画面', 'Refresh the picture', '画面を更新', '화면 새로고침'],
    ['顯示哪個畫面', '显示哪个画面', 'Which screen to show', '表示する画面', '표시할 화면'],
    ['手機實際顯示的畫面', '手机实际显示的画面', 'What the phone itself is showing', 'スマホに実際に表示されている画面', '휴대폰에 실제로 표시되는 화면'],
    ['Agent 在背景另開的畫面，不影響手機螢幕', 'Agent 在后台另开的画面，不影响手机屏幕', 'A separate screen the agent opened; the phone screen is not affected', 'エージェントが裏で開いた画面です。スマホの画面には影響しません', '에이전트가 뒤에서 연 화면이며 휴대폰 화면에는 영향이 없습니다'],
    ['關閉背景畫面', '关闭后台画面', 'Close the background screen', 'バックグラウンド画面を閉じる', '백그라운드 화면 닫기'],
    ['輸入文字到手機', '输入文字到手机', 'Type on the phone', 'スマホに文字を入力', '휴대폰에 텍스트 입력'],
    ['關閉', '关闭', 'Close', '閉じる', '닫기'],

    // Viewer: SIM sheet
    ['SIM 卡', 'SIM 卡', 'SIM cards', 'SIM カード', 'SIM 카드'],
    ['讀不到號碼時可以自己填，按 Enter 或「儲存」。填的號碼跟著這張 SIM 卡，換到別支手機也會顯示；清空後儲存，就改回 SIM 卡上的號碼。', '读不到号码时可以自己填，按 Enter 或“保存”。填的号码跟着这张 SIM 卡，换到别的手机也会显示；清空后保存，就改回 SIM 卡上的号码。', 'If no number can be read, type it and press Enter or Save. It stays with this SIM card, even in another phone. Save an empty field to go back to the number on the SIM.', '番号を読み取れないときは、入力して Enter か「保存」を押してください。番号はこの SIM カードに紐づき、別のスマホに入れても表示されます。空にして保存すると SIM カードの番号に戻ります。', '번호를 읽을 수 없으면 직접 입력하고 Enter 또는 ‘저장’을 누르세요. 입력한 번호는 이 SIM 카드를 따라가므로 다른 휴대폰에서도 표시됩니다. 비우고 저장하면 SIM 카드의 번호로 돌아갑니다.'],
    ['號碼來自 SIM 卡', '号码来自 SIM 卡', 'Number from the SIM', 'SIM カードの番号', 'SIM 카드의 번호'],
    ['號碼是自己填的', '号码是自己填的', 'Number you typed', '自分で入力した番号', '직접 입력한 번호'],
    ['讀不到號碼', '读不到号码', 'Number not available', '番号を読み取れません', '번호를 읽을 수 없음'],
    ['卡 {0}', '卡 {0}', 'SIM {0}', 'SIM {0}', 'SIM {0}'],
    ['沒有號碼，可以自己填', '没有号码，可以自己填', 'No number; type one', '番号がありません。入力できます', '번호 없음, 직접 입력 가능'],
    ['卡 {0} 的電話號碼', '卡 {0} 的电话号码', 'Phone number of SIM {0}', 'SIM {0} の電話番号', 'SIM {0}의 전화번호'],
    ['儲存', '保存', 'Save', '保存', '저장'],
    ['號碼沒有變更', '号码没有变更', 'The number has not changed', '番号は変わっていません', '번호가 바뀌지 않았습니다'],
    ['已儲存卡 {0} 的號碼', '已保存卡 {0} 的号码', 'Saved the number of SIM {0}', 'SIM {0} の番号を保存しました', 'SIM {0}의 번호를 저장했습니다'],
    ['卡 {0} 改回 SIM 卡上的號碼', '卡 {0} 改回 SIM 卡上的号码', 'SIM {0} is back to the number on the card', 'SIM {0} をカードの番号に戻しました', 'SIM {0}을(를) 카드의 번호로 되돌렸습니다'],
    ['SIM 卡序號（ICCID）：{0}', 'SIM 卡序列号（ICCID）：{0}', 'SIM serial number (ICCID): {0}', 'SIM カードの識別番号（ICCID）：{0}', 'SIM 카드 일련번호(ICCID): {0}'],
    ['SIM 卡 · {0}', 'SIM 卡 · {0}', 'SIM cards · {0}', 'SIM カード · {0}', 'SIM 카드 · {0}'],
    ['正在讀取 SIM 卡…', '正在读取 SIM 卡…', 'Reading the SIM cards…', 'SIM カードを読み取っています…', 'SIM 카드를 읽는 중…'],
    ['這支手機沒有插 SIM 卡', '这台手机没有插 SIM 卡', 'This phone has no SIM card', 'このスマホには SIM カードが入っていません', '이 휴대폰에는 SIM 카드가 없습니다'],

    // Viewer: Wi-Fi sheet
    ['無線連線', '无线连接', 'Wireless connection', 'ワイヤレス接続', '무선 연결'],
    ['USB 連著的手機準備 Wi-Fi', '为 USB 连着的手机准备 Wi-Fi', 'Prepare Wi-Fi for phones on USB', 'USB 接続中のスマホで Wi-Fi を準備', 'USB로 연결된 휴대폰의 Wi-Fi 준비'],
    ['手機和這台電腦要連同一個 Wi-Fi。準備時畫面會中斷幾秒；之後插著線走 USB，拔掉線自動改用 Wi-Fi。', '手机和这台电脑要连同一个 Wi-Fi。准备时画面会中断几秒；之后插着线走 USB，拔掉线自动改用 Wi-Fi。', 'The phone and this computer must be on the same Wi-Fi. The picture stops for a few seconds while preparing. After that, USB is used while plugged in and Wi-Fi once you unplug.', 'スマホとこのパソコンを同じ Wi-Fi に接続してください。準備中は数秒間画面が止まります。その後はケーブル接続中は USB、抜くと自動で Wi-Fi に切り替わります。', '휴대폰과 이 컴퓨터가 같은 Wi-Fi에 있어야 합니다. 준비하는 동안 화면이 몇 초간 끊깁니다. 이후에는 케이블이 꽂혀 있으면 USB를, 뽑으면 자동으로 Wi-Fi를 사용합니다.'],
    ['掃碼配對（Android 11 以上）', '扫码配对（Android 11 以上）', 'Pair with a QR code (Android 11 or later)', 'QR コードでペア設定（Android 11 以降）', 'QR 코드로 페어링(Android 11 이상)'],
    ['正在產生 QR 碼…', '正在生成二维码…', 'Creating the QR code…', 'QR コードを作成しています…', 'QR 코드를 만드는 중…'],
    ['重新產生 QR 碼', '重新生成二维码', 'New QR code', 'QR コードを作り直す', 'QR 코드 다시 만들기'],
    ['手機打開「設定 → 開發者選項 → 無線調試」，並把它開啟', '手机打开“设置 → 开发者选项 → 无线调试”，并把它开启', 'On the phone, open Settings → Developer options → Wireless debugging and turn it on', 'スマホで「設定 → 開発者向けオプション → ワイヤレス デバッグ」を開いてオンにします', '휴대폰에서 ‘설정 → 개발자 옵션 → 무선 디버깅’을 열고 켜세요'],
    ['點「使用二維碼配對裝置」，掃描上面的 QR 碼', '点“使用二维码配对设备”，扫描上面的二维码', 'Tap “Pair device with QR code” and scan the code above', '「QR コードによるデバイスのペア設定」をタップして、上の QR コードを読み取ります', '‘QR 코드로 기기 페어링’을 누르고 위의 QR 코드를 스캔하세요'],
    ['用配對碼或 IP 位址連線', '用配对码或 IP 地址连接', 'Connect with a pairing code or IP address', 'ペア設定コードまたは IP アドレスで接続', '페어링 코드 또는 IP 주소로 연결'],
    ['配對', '配对', 'Pair', 'ペア設定', '페어링'],
    ['手機「無線調試 → 使用配對碼配對裝置」的畫面上有 IP、埠號和配對碼。', '手机“无线调试 → 使用配对码配对设备”的画面上有 IP、端口和配对码。', 'The phone shows the IP address, port and code under Wireless debugging → Pair device with pairing code.', 'IP アドレス、ポート、コードは、スマホの「ワイヤレス デバッグ → ペア設定コードによるデバイスのペア設定」に表示されます。', 'IP, 포트, 페어링 코드는 휴대폰의 ‘무선 디버깅 → 페어링 코드로 기기 페어링’ 화면에 있습니다.'],
    ['連線', '连接', 'Connect', '接続', '연결'],
    ['已用 Wi-Fi 連線', '已用 Wi-Fi 连接', 'Connected over Wi-Fi', 'Wi-Fi で接続中', 'Wi-Fi로 연결됨'],
    ['最近連過', '最近连过', 'Recent', '最近の接続', '최근 연결'],
    ['無線調試配對 QR 碼', '无线调试配对二维码', 'QR code for wireless debugging', 'ワイヤレス デバッグのペア設定用 QR コード', '무선 디버깅 페어링 QR 코드'],
    ['配對 IP:埠', '配对 IP:端口', 'Pairing IP:port', 'ペア設定用 IP:ポート', '페어링 IP:포트'],
    ['配對 IP 和埠號', '配对 IP 和端口', 'Pairing IP address and port', 'ペア設定用の IP アドレスとポート', '페어링 IP 주소와 포트'],
    ['配對碼', '配对码', 'Pairing code', 'ペア設定コード', '페어링 코드'],
    ['IP:埠，例如 192.168.1.20:5555', 'IP:端口，例如 192.168.1.20:5555', 'IP:port, e.g. 192.168.1.20:5555', 'IP:ポート（例：192.168.1.20:5555）', 'IP:포트(예: 192.168.1.20:5555)'],
    ['IP 和埠號', 'IP 和端口', 'IP address and port', 'IP アドレスとポート', 'IP 주소와 포트'],
    ['＋ 無線連線…', '＋ 无线连接…', '+ Wireless connection…', '＋ ワイヤレス接続…', '＋ 무선 연결…'],
    ['和背景服務的連線中斷，請稍後再試', '和后台服务的连接中断，请稍后再试', 'Lost the connection to the background service. Try again in a moment', 'バックグラウンドサービスとの接続が切れました。少し待ってからやり直してください', '백그라운드 서비스와의 연결이 끊겼습니다. 잠시 후 다시 시도하세요'],
    ['（無線調試）', '（无线调试）', ' (wireless debugging)', '（ワイヤレス デバッグ）', ' (무선 디버깅)'],
    ['Wi-Fi 已準備好，拔掉 USB 線會自動改用 Wi-Fi', 'Wi-Fi 已准备好，拔掉 USB 线会自动改用 Wi-Fi', 'Wi-Fi is ready; unplug USB to switch to it', 'Wi-Fi の準備ができました。USB を抜くと自動で切り替わります', 'Wi-Fi가 준비되었습니다. USB를 뽑으면 자동으로 전환됩니다'],
    ['已準備', '已准备', 'Ready', '準備済み', '준비됨'],
    ['準備 Wi-Fi', '准备 Wi-Fi', 'Prepare Wi-Fi', 'Wi-Fi を準備', 'Wi-Fi 준비'],
    ['正在幫 {0} 準備 Wi-Fi 連線…', '正在为 {0} 准备 Wi-Fi 连接…', 'Preparing Wi-Fi for {0}…', '{0} の Wi-Fi 接続を準備しています…', '{0}의 Wi-Fi 연결을 준비하는 중…'],
    ['中斷', '断开', 'Disconnect', '切断', '연결 해제'],
    ['正在中斷 Wi-Fi 連線…', '正在断开 Wi-Fi 连接…', 'Disconnecting Wi-Fi…', 'Wi-Fi 接続を切断しています…', 'Wi-Fi 연결을 해제하는 중…'],
    ['正在連線到 {0}…', '正在连接到 {0}…', 'Connecting to {0}…', '{0} に接続しています…', '{0}에 연결하는 중…'],
    ['無線連線失敗', '无线连接失败', 'The wireless connection failed', 'ワイヤレス接続に失敗しました', '무선 연결에 실패했습니다'],
    ['已中斷 Wi-Fi 連線', '已断开 Wi-Fi 连接', 'Wi-Fi disconnected', 'Wi-Fi 接続を切断しました', 'Wi-Fi 연결을 해제했습니다'],
    ['已用 Wi-Fi 連上手機', '已用 Wi-Fi 连上手机', 'Phone connected over Wi-Fi', 'Wi-Fi でスマホに接続しました', 'Wi-Fi로 휴대폰에 연결했습니다'],
    ['正在配對…', '正在配对…', 'Pairing…', 'ペア設定しています…', '페어링하는 중…'],

    // Viewer: multi-phone view
    ['同步操作', '同步操作', 'Mirror input', '操作を同期', '동작 동기화'],
    ['開啟後，在任何一支手機上點擊、滑動、按鍵或打字，其他手機都會做同樣的操作', '开启后，在任何一台手机上点击、滑动、按键或打字，其他手机都会做同样的操作', 'When on, taps, swipes, keys and typing on any phone are repeated on all the others', 'オンにすると、どれか 1 台でのタップ、スワイプ、キー、文字入力が他のスマホでも同じように行われます', '켜면 한 휴대폰에서 한 탭, 스와이프, 키, 입력이 다른 휴대폰에서도 똑같이 실행됩니다'],
    ['回到單支手機', '回到单台手机', 'Back to one phone', '1 台表示に戻る', '한 대 보기로 돌아가기'],
    ['操作任何一支，其他手機會跟著做', '操作任何一台，其他手机会跟着做', 'Whatever you do on one phone is repeated on the others', '1 台を操作すると他のスマホも同じ動作をします', '한 대를 조작하면 다른 휴대폰도 따라 합니다'],
    ['放大', '放大', 'Enlarge', '拡大', '크게'],
    ['只看這支手機', '只看这台手机', 'Show only this phone', 'このスマホだけを表示', '이 휴대폰만 보기'],
    ['多機畫面 · {0} 支', '多机画面 · {0} 台', 'All phones · {0}', '複数台表示 · {0} 台', '여러 대 보기 · {0}대'],
    ['（另有 {0} 支未顯示）', '（另有 {0} 台未显示）', ' ({0} more not shown)', '（他 {0} 台は非表示）', ' ({0}대 더 있음)'],

    // Viewer: controls
    ['返回', '返回', 'Back', '戻る', '뒤로'],
    ['主頁', '主页', 'Home', 'ホーム', '홈'],
    ['多工', '多任务', 'Recent apps', '最近使ったアプリ', '최근 앱'],
    ['電源', '电源', 'Power', '電源', '전원'],
    ['關閉手機螢幕（這裡照樣能看、能操作）', '关闭手机屏幕（这里照样能看、能操作）', 'Turn off the phone screen (you can still see and control it here)', 'スマホの画面をオフにする（ここでは引き続き表示・操作できます）', '휴대폰 화면 끄기(여기서는 계속 보고 조작할 수 있습니다)'],
    ['關閉手機螢幕', '关闭手机屏幕', 'Turn off the phone screen', 'スマホの画面をオフにする', '휴대폰 화면 끄기'],
    ['打開手機螢幕', '打开手机屏幕', 'Turn on the phone screen', 'スマホの画面をオンにする', '휴대폰 화면 켜기'],
    ['把手機聲音傳到電腦（期間手機本身不出聲）', '把手机声音传到电脑（期间手机本身不出声）', 'Play the phone’s sound on this computer (the phone itself stays silent)', 'スマホの音をパソコンで再生（その間スマホからは音が出ません）', '휴대폰 소리를 컴퓨터로 듣기(그동안 휴대폰에서는 소리가 나지 않습니다)'],
    ['把手機聲音傳到電腦', '把手机声音传到电脑', 'Play the phone’s sound on this computer', 'スマホの音をパソコンで再生', '휴대폰 소리를 컴퓨터로 듣기'],
    ['停止傳送手機聲音（手機恢復自己出聲）', '停止传送手机声音（手机恢复自己出声）', 'Stop sending the phone’s sound (it plays on the phone again)', 'スマホの音の転送を停止（スマホから音が出るようになります）', '휴대폰 소리 전송 중지(다시 휴대폰에서 소리가 납니다)'],
    ['手機聲音傳到電腦中，手機本身暫時不出聲', '正在把手机声音传到电脑，手机本身暂时不出声', 'Phone sound is playing on this computer; the phone is silent for now', 'スマホの音をパソコンで再生中です。スマホからは音が出ません', '휴대폰 소리를 컴퓨터로 재생 중이며, 휴대폰에서는 소리가 나지 않습니다'],
    ['這個瀏覽器不能播放手機聲音', '这个浏览器不能播放手机声音', 'This browser cannot play the phone’s sound', 'このブラウザではスマホの音を再生できません', '이 브라우저에서는 휴대폰 소리를 재생할 수 없습니다'],
    ['開始錄影（存成 MP4 到桌面）', '开始录屏（存成 MP4 到桌面）', 'Start recording (saved as MP4 on the desktop)', '録画を開始（MP4 でデスクトップに保存）', '녹화 시작(MP4로 바탕화면에 저장)'],
    ['開始錄影', '开始录屏', 'Start recording', '録画を開始', '녹화 시작'],
    ['開始錄影（含手機聲音）', '开始录屏（含手机声音）', 'Recording started, with phone sound', '録画を開始しました（スマホの音を含む）', '녹화 시작(휴대폰 소리 포함)'],
    ['截圖並複製到剪貼簿', '截图并复制到剪贴板', 'Copy a screenshot to the clipboard', 'スクリーンショットをクリップボードにコピー', '스크린샷을 클립보드에 복사'],
    ['截圖選項', '截图选项', 'Screenshot options', 'スクリーンショットのオプション', '스크린샷 옵션'],
    ['截圖並儲存到桌面', '截图并保存到桌面', 'Save a screenshot to the desktop', 'スクリーンショットをデスクトップに保存', '스크린샷을 바탕화면에 저장'],
    ['自動把電腦剪貼簿同步到手機', '自动把电脑剪贴板同步到手机', 'Sync this computer’s clipboard to the phone', 'パソコンのクリップボードをスマホに自動で同期', '컴퓨터 클립보드를 휴대폰에 자동 동기화'],
    ['開啟後，電腦上複製的文字會自動放進手機剪貼簿（包括從其他裝置透過通用剪貼簿傳來的內容）', '开启后，电脑上复制的文字会自动放进手机剪贴板（包括从其他设备通过通用剪贴板传来的内容）', 'When on, text copied on this computer goes to the phone’s clipboard, including text from other devices through Universal Clipboard', 'オンにすると、パソコンでコピーした文字がスマホのクリップボードに自動で入ります（ユニバーサルクリップボードで他のデバイスから届いた内容も含みます）', '켜면 컴퓨터에서 복사한 텍스트가 휴대폰 클립보드에 자동으로 들어갑니다(유니버설 클립보드로 다른 기기에서 온 내용 포함)'],

    // Viewer: messages
    ['此瀏覽器不支援 WebCodecs', '此浏览器不支持 WebCodecs', 'This browser does not support WebCodecs', 'このブラウザは WebCodecs に対応していません', '이 브라우저는 WebCodecs를 지원하지 않습니다'],
    ['無法啟用硬體 H.264 解碼', '无法启用硬件 H.264 解码', 'Hardware H.264 decoding is not available', 'ハードウェア H.264 デコードを利用できません', '하드웨어 H.264 디코딩을 사용할 수 없습니다'],
    ['即時待命 · H.264', '实时待命 · H.264', 'Live, idle · H.264', 'ライブ待機中 · H.264', '실시간 대기 · H.264'],
    ['即時 · H.264', '实时 · H.264', 'Live · H.264', 'ライブ · H.264', '실시간 · H.264'],
    ['正在切換解碼器重試…', '正在切换解码器重试…', 'Trying another decoder…', '別のデコーダーで再試行しています…', '다른 디코더로 다시 시도하는 중…'],
    ['沒有連線的手機', '没有连接的手机', 'No phone connected', '接続中のスマホはありません', '연결된 휴대폰 없음'],
    ['已重新請求關鍵影格', '已重新请求关键帧', 'Requested a fresh keyframe', 'キーフレームを再取得しました', '키프레임을 다시 요청했습니다'],
    ['尚未連線手機', '尚未连接手机', 'No phone is connected', 'スマホが接続されていません', '연결된 휴대폰이 없습니다'],
    ['截圖中…', '正在截图…', 'Taking a screenshot…', 'スクリーンショットを撮っています…', '스크린샷을 찍는 중…'],
    ['正在打開手機螢幕…', '正在打开手机屏幕…', 'Turning on the phone screen…', 'スマホの画面をオンにしています…', '휴대폰 화면을 켜는 중…'],
    ['手機螢幕已關閉，這裡照樣能操作', '手机屏幕已关闭，这里照样能操作', 'The phone screen is off; you can still control it here', 'スマホの画面をオフにしました。ここでは引き続き操作できます', '휴대폰 화면을 껐습니다. 여기서는 계속 조작할 수 있습니다'],
    ['尚未連線，名稱沒有儲存', '尚未连接，名称没有保存', 'Not connected, so the name was not saved', '接続されていないため、名前を保存できませんでした', '연결되지 않아 이름을 저장하지 못했습니다'],
    ['已改名為「{0}」', '已改名为“{0}”', 'Renamed to “{0}”', '名前を「{0}」に変更しました', '이름을 ‘{0}’(으)로 바꿨습니다'],
    ['已恢復手機本身的名稱', '已恢复手机本身的名称', 'Back to the phone’s own name', 'スマホ本来の名前に戻しました', '휴대폰의 원래 이름으로 되돌렸습니다'],
    ['已連線 · H.264', '已连接 · H.264', 'Connected · H.264', '接続済み · H.264', '연결됨 · H.264'],
    ['背景畫面已關閉', '后台画面已关闭', 'The background screen was closed', 'バックグラウンド画面を閉じました', '백그라운드 화면이 닫혔습니다'],
    ['截圖失敗：{0}', '截图失败：{0}', 'Screenshot failed: {0}', 'スクリーンショットに失敗しました：{0}', '스크린샷 실패: {0}'],
    ['截圖已複製到剪貼簿', '截图已复制到剪贴板', 'Screenshot copied to the clipboard', 'スクリーンショットをクリップボードにコピーしました', '스크린샷을 클립보드에 복사했습니다'],
    ['已儲存到桌面：{0}', '已保存到桌面：{0}', 'Saved to the desktop: {0}', 'デスクトップに保存しました：{0}', '바탕화면에 저장했습니다: {0}'],
    ['已複製到電腦剪貼簿', '已复制到电脑剪贴板', 'Copied to this computer’s clipboard', 'パソコンのクリップボードにコピーしました', '컴퓨터 클립보드에 복사했습니다'],
    ['電腦剪貼簿已同步到手機', '电脑剪贴板已同步到手机', 'Clipboard synced to the phone', 'クリップボードをスマホに同期しました', '클립보드를 휴대폰에 동기화했습니다'],
    ['已拔線，改用 Wi-Fi 連線', '已拔线，改用 Wi-Fi 连接', 'Unplugged; now on Wi-Fi', 'ケーブルが抜けたため Wi-Fi に切り替えました', '케이블이 빠져 Wi-Fi로 전환했습니다'],
    ['已插上 USB，改用 USB 連線', '已插上 USB，改用 USB 连接', 'USB plugged in; now on USB', 'USB が接続されたため USB に切り替えました', 'USB가 연결되어 USB로 전환했습니다'],
    ['連線錯誤', '连接错误', 'Connection error', '接続エラー', '연결 오류'],
    ['還沒有連上手機', '还没有连上手机', 'No phone connected yet', 'スマホにまだ接続していません', '아직 휴대폰이 연결되지 않았습니다'],
    ['重連中…', '重连中…', 'Reconnecting…', '再接続中…', '다시 연결 중…'],
    ['● 錄影 {0}:{1}', '● 录屏 {0}:{1}', '● REC {0}:{1}', '● 録画 {0}:{1}', '● 녹화 {0}:{1}'],
    ['畫面旋轉，錄影已結束。', '画面旋转，录屏已结束。', 'The screen rotated, so recording stopped. ', '画面が回転したため録画を終了しました。', '화면이 회전하여 녹화를 끝냈습니다. '],
    ['畫面中斷，錄影已結束。', '画面中断，录屏已结束。', 'The stream ended, so recording stopped. ', '映像が途切れたため録画を終了しました。', '화면이 끊겨 녹화를 끝냈습니다. '],
    ['{0}已存到桌面：{1}（{2} 秒）', '{0}已存到桌面：{1}（{2} 秒）', '{0}Saved to the desktop: {1} ({2} s)', '{0}デスクトップに保存しました：{1}（{2} 秒）', '{0}바탕화면에 저장했습니다: {1} ({2}초)'],
    ['{0}已存到 {1}（{2} 秒）', '{0}已存到 {1}（{2} 秒）', '{0}Saved to {1} ({2} s)', '{0}{1} に保存しました（{2} 秒）', '{0}{1}에 저장했습니다({2}초)'],
    ['錄影失敗：{0}', '录屏失败：{0}', 'Recording failed: {0}', '録画に失敗しました：{0}', '녹화 실패: {0}'],
    ['只能傳檔案，不能傳資料夾', '只能传文件，不能传文件夹', 'Only files can be sent, not folders', '送信できるのはファイルだけです。フォルダは送信できません', '파일만 보낼 수 있으며 폴더는 보낼 수 없습니다'],
    ['正在傳送 {0}… {1}%', '正在传送 {0}… {1}%', 'Sending {0}… {1}%', '{0} を送信しています… {1}%', '{0} 보내는 중… {1}%'],
    ['正在安裝 {0}…（手機可能要你按允許）', '正在安装 {0}…（手机可能要你按允许）', 'Installing {0}… (you may need to allow it on the phone)', '{0} をインストールしています…（スマホで許可が必要な場合があります）', '{0} 설치 중… (휴대폰에서 허용해야 할 수 있습니다)'],
    ['正在存到手機…', '正在存到手机…', 'Saving to the phone…', 'スマホに保存しています…', '휴대폰에 저장하는 중…'],
    ['已安裝 {0}', '已安装 {0}', 'Installed {0}', '{0} をインストールしました', '{0} 설치 완료'],
    ['已傳到手機的 Download：{0}', '已传到手机的 Download：{0}', 'Sent to the phone’s Download folder: {0}', 'スマホの Download に送信しました：{0}', '휴대폰의 Download로 보냈습니다: {0}'],
    ['{0} 傳送失敗：{1}', '{0} 传送失败：{1}', 'Could not send {0}: {1}', '{0} を送信できませんでした：{1}', '{0} 전송 실패: {1}'],
    ['{0} 傳送失敗：和背景服務的連線中斷', '{0} 传送失败：和后台服务的连接中断', 'Could not send {0}: lost the connection to the background service', '{0} を送信できませんでした：バックグラウンドサービスとの接続が切れました', '{0} 전송 실패: 백그라운드 서비스와의 연결이 끊겼습니다'],
    ['正在傳送並安裝 {0}…', '正在传送并安装 {0}…', 'Sending and installing {0}…', '{0} を送信してインストールしています…', '{0} 전송 및 설치 중…'],
    ['正在傳送 {0}…', '正在传送 {0}…', 'Sending {0}…', '{0} を送信しています…', '{0} 보내는 중…'],

    // Worker: devices, screenshots, streams
    ['找不到 adb：請先在這台電腦安裝 Android SDK Platform-Tools（macOS 可以執行 brew install android-platform-tools），再重新連接', '找不到 adb：请先在这台电脑安装 Android SDK Platform-Tools（macOS 可以执行 brew install android-platform-tools），再重新连接', 'adb was not found. Install Android SDK Platform-Tools on this computer (on macOS: brew install android-platform-tools), then reconnect', 'adb が見つかりません。このパソコンに Android SDK Platform-Tools をインストールしてから（macOS では brew install android-platform-tools）、再接続してください', 'adb를 찾을 수 없습니다. 이 컴퓨터에 Android SDK Platform-Tools를 설치한 뒤(macOS: brew install android-platform-tools) 다시 연결하세요'],
    ['手機沒有回傳結果', '手机没有返回结果', 'the phone returned no result', 'スマホから結果が返りませんでした', '휴대폰이 결과를 반환하지 않았습니다'],
    ['讀不到 SIM 卡資訊：{0}', '读不到 SIM 卡信息：{0}', 'Could not read the SIM cards: {0}', 'SIM カードの情報を読み取れません：{0}', 'SIM 카드 정보를 읽을 수 없습니다: {0}'],
    ['找不到這支手機', '找不到这台手机', 'This phone was not found', 'このスマホが見つかりません', '이 휴대폰을 찾을 수 없습니다'],
    ['這支手機沒有卡 {0}', '这台手机没有卡 {0}', 'This phone has no SIM {0}', 'このスマホには SIM {0} がありません', '이 휴대폰에는 SIM {0}이(가) 없습니다'],
    ['已重新啟動 adb 以恢復 Wi-Fi 連線，即時畫面會重新連線', '已重新启动 adb 以恢复 Wi-Fi 连接，实时画面会重新连接', 'Restarted adb to restore the Wi-Fi connection; the live view will reconnect', 'Wi-Fi 接続を復旧するため adb を再起動しました。ライブ表示は再接続されます', 'Wi-Fi 연결을 복구하려고 adb를 다시 시작했습니다. 실시간 화면이 다시 연결됩니다'],
    ['找不到已授權連線的 Android 裝置：請用 USB 接上並開啟 USB 除錯，或在側邊欄用「無線連線」配對。', '找不到已授权连接的 Android 设备：请用 USB 接上并开启 USB 调试，或在侧边栏用“无线连接”配对。', 'No authorized Android device is connected. Plug one in over USB with USB debugging on, or pair one with “Wireless connection” in the sidebar.', '許可済みの Android デバイスが接続されていません。USB デバッグをオンにして USB でつなぐか、サイドバーの「ワイヤレス接続」でペア設定してください。', '승인된 Android 기기가 연결되어 있지 않습니다. USB 디버깅을 켜고 USB로 연결하거나 사이드바의 ‘무선 연결’로 페어링하세요.'],
    ['找不到序號為 {0} 的連線裝置，可用裝置：{1}', '找不到序列号为 {0} 的已连接设备，可用设备：{1}', 'No connected device has the serial {0}. Available: {1}', 'シリアル番号 {0} のデバイスは接続されていません。利用可能：{1}', '일련번호가 {0}인 연결된 기기가 없습니다. 사용 가능: {1}'],
    ['手機回傳的截圖不是有效的 PNG', '手机返回的截图不是有效的 PNG', 'The screenshot from the phone is not a valid PNG', 'スマホから届いたスクリーンショットは有効な PNG ではありません', '휴대폰이 보낸 스크린샷이 올바른 PNG가 아닙니다'],
    ['找不到背景畫面的截圖來源（這支手機可能不支援擷取虛擬畫面）', '找不到后台画面的截图来源（这台手机可能不支持截取虚拟画面）', 'The background screen could not be captured (this phone may not support capturing virtual displays)', 'バックグラウンド画面を取得できません（このスマホは仮想ディスプレイの取得に対応していない可能性があります）', '백그라운드 화면을 캡처할 수 없습니다(이 휴대폰이 가상 화면 캡처를 지원하지 않을 수 있습니다)'],
    ['背景畫面沒有開啟', '后台画面没有开启', 'The background screen is not open', 'バックグラウンド画面は開いていません', '백그라운드 화면이 열려 있지 않습니다'],
    ['Android 截圖', 'Android 截图', 'Android Screenshot', 'Android スクリーンショット', 'Android 스크린샷'],
    ['桌面上同名截圖太多，無法儲存', '桌面上同名文件太多，无法保存', 'Too many files with this name on the desktop', 'デスクトップに同じ名前のファイルが多すぎます', '바탕화면에 같은 이름의 파일이 너무 많습니다'],
    ['截圖儲存目前只支援 macOS', '保存截图目前只支持 macOS', 'Saving screenshots works only on macOS for now', 'スクリーンショットの保存は現在 macOS のみ対応しています', '스크린샷 저장은 현재 macOS에서만 지원됩니다'],
    ['找不到 scrcpy-server：外掛內建的 bin/scrcpy-server 遺失，請重新安裝外掛。', '找不到 scrcpy-server：插件自带的 bin/scrcpy-server 丢失，请重新安装插件。', 'bin/scrcpy-server is missing from the plugin. Reinstall the plugin.', 'プラグイン内の bin/scrcpy-server が見つかりません。プラグインを再インストールしてください。', '플러그인에 포함된 bin/scrcpy-server가 없습니다. 플러그인을 다시 설치하세요.'],
    ['scrcpy-server 啟動失敗（exit={0}）', 'scrcpy-server 启动失败（exit={0}）', 'scrcpy-server failed to start (exit={0})', 'scrcpy-server を起動できませんでした（exit={0}）', 'scrcpy-server를 시작하지 못했습니다(exit={0})'],
    ['無法連接手機端 scrcpy-server 視訊通道', '无法连接手机端 scrcpy-server 视频通道', 'Could not connect to the video channel of scrcpy-server on the phone', 'スマホ側の scrcpy-server の映像チャンネルに接続できませんでした', '휴대폰의 scrcpy-server 영상 채널에 연결할 수 없습니다'],
    ['背景畫面建立失敗：手機沒有回報虛擬畫面（需要 Android 10 以上）', '后台画面创建失败：手机没有返回虚拟画面（需要 Android 10 以上）', 'Could not open the background screen: the phone reported no virtual display (Android 10 or later is required)', 'バックグラウンド画面を開けませんでした。スマホが仮想ディスプレイを返しませんでした（Android 10 以降が必要です）', '백그라운드 화면을 열지 못했습니다. 휴대폰이 가상 화면을 알려 주지 않았습니다(Android 10 이상 필요)'],
    ['scrcpy-server 未回報畫面尺寸，即時畫面啟動失敗', 'scrcpy-server 没有返回画面尺寸，实时画面启动失败', 'Could not start the live view: scrcpy-server did not report the screen size', 'ライブ表示を開始できませんでした。scrcpy-server が画面サイズを返しませんでした', '실시간 화면을 시작하지 못했습니다. scrcpy-server가 화면 크기를 알려 주지 않았습니다'],
    ['手機聲音無法啟動：{0}', '手机声音无法启动：{0}', 'Could not start the phone’s sound: {0}', 'スマホの音を開始できませんでした：{0}', '휴대폰 소리를 시작할 수 없습니다: {0}'],
    ['手機聲音無法啟動', '手机声音无法启动', 'Could not start the phone’s sound', 'スマホの音を開始できませんでした', '휴대폰 소리를 시작할 수 없습니다'],
    ['這支手機不能把聲音傳到電腦（需要 Android 11 以上）', '这台手机不能把声音传到电脑（需要 Android 11 以上）', 'This phone cannot send its sound to the computer (Android 11 or later is required)', 'このスマホは音をパソコンに送れません（Android 11 以降が必要です）', '이 휴대폰은 소리를 컴퓨터로 보낼 수 없습니다(Android 11 이상 필요)'],
    ['手機拒絕擷取聲音{0}', '手机拒绝采集声音{0}', 'The phone refused to capture its sound{0}', 'スマホが音の取得を拒否しました{0}', '휴대폰이 소리 캡처를 거부했습니다{0}'],
    ['控制通道未連線，無法切換手機螢幕', '控制通道未连接，无法切换手机屏幕', 'The control channel is not connected, so the phone screen cannot be switched', '制御チャンネルが未接続のため、スマホの画面を切り替えられません', '제어 채널이 연결되지 않아 휴대폰 화면을 전환할 수 없습니다'],
    ['切換手機螢幕失敗：{0}', '切换手机屏幕失败：{0}', 'Could not switch the phone screen: {0}', 'スマホの画面を切り替えられませんでした：{0}', '휴대폰 화면 전환 실패: {0}'],
    ['讀取電腦剪貼簿失敗：{0}', '读取电脑剪贴板失败：{0}', 'Could not read this computer’s clipboard: {0}', 'パソコンのクリップボードを読み取れませんでした：{0}', '컴퓨터 클립보드를 읽지 못했습니다: {0}'],
    ['讀取裝置清單失敗：{0}', '读取设备列表失败：{0}', 'Could not read the device list: {0}', 'デバイスの一覧を取得できませんでした：{0}', '기기 목록을 읽지 못했습니다: {0}'],
    ['儲存號碼失敗：{0}', '保存号码失败：{0}', 'Could not save the number: {0}', '番号を保存できませんでした：{0}', '번호를 저장하지 못했습니다: {0}'],
    ['改名失敗：{0}', '重命名失败：{0}', 'Could not rename the phone: {0}', '名前を変更できませんでした：{0}', '이름을 바꾸지 못했습니다: {0}'],

    // Worker: recording and files
    ['Android 錄影', 'Android 录屏', 'Android Recording', 'Android 録画', 'Android 녹화'],
    ['已經在錄影了，先停止目前的錄影', '已经在录屏了，先停止当前的录屏', 'A recording is already running; stop it first', 'すでに録画中です。先に現在の録画を停止してください', '이미 녹화 중입니다. 먼저 현재 녹화를 중지하세요'],
    ['即時畫面還沒開始，沒辦法錄影', '实时画面还没开始，没办法录屏', 'The live view has not started, so there is nothing to record', 'ライブ表示が始まっていないため録画できません', '실시간 화면이 시작되지 않아 녹화할 수 없습니다'],
    ['目前沒有在錄影', '当前没有在录屏', 'Nothing is being recorded', '録画していません', '녹화 중이 아닙니다'],
    ['錄影已經停止', '录屏已经停止', 'The recording has already stopped', '録画はすでに停止しています', '녹화가 이미 중지되었습니다'],
    ['還沒有收到任何畫面，沒有錄到內容', '还没有收到任何画面，没有录到内容', 'No picture arrived, so nothing was recorded', '映像が届かなかったため、何も録画されませんでした', '화면이 수신되지 않아 녹화된 내용이 없습니다'],
    ['錄影中。完成後呼叫 record_screen（action: stop），檔案會存到 {0}。', '录屏中。完成后调用 record_screen（action: stop），文件会存到 {0}。', 'Recording. Call record_screen with action: stop when done; the file is saved to {0}.', '録画中です。終わったら record_screen（action: stop）を呼び出してください。ファイルは {0} に保存されます。', '녹화 중입니다. 끝나면 record_screen(action: stop)을 호출하세요. 파일은 {0}에 저장됩니다.'],
    ['上傳中斷', '上传中断', 'The upload was interrupted', 'アップロードが中断されました', '업로드가 중단되었습니다'],
    ['請提供電腦上檔案的完整路徑', '请提供电脑上文件的完整路径', 'Give the full path of a file on this computer', 'パソコン上のファイルのフルパスを指定してください', '컴퓨터에 있는 파일의 전체 경로를 지정하세요'],
    ['找不到檔案：{0}', '找不到文件：{0}', 'File not found: {0}', 'ファイルが見つかりません：{0}', '파일을 찾을 수 없습니다: {0}'],
    ['手機拒絕了安裝：請在手機上按「允許」，小米手機還要在開發者選項打開「USB 安裝」', '手机拒绝了安装：请在手机上按“允许”，小米手机还要在开发者选项打开“USB 安装”', 'The phone refused the install. Allow it on the phone; Xiaomi phones also need “Install via USB” in Developer options', 'スマホがインストールを拒否しました。スマホで許可してください。Xiaomi では開発者向けオプションの「USB 経由でインストール」もオンにする必要があります', '휴대폰이 설치를 거부했습니다. 휴대폰에서 허용하세요. 샤오미 휴대폰은 개발자 옵션에서 ‘USB를 통해 설치’도 켜야 합니다'],
    ['手機上已經有更新版本的這個 App，不能裝舊版', '手机上已经有更新版本的这个 App，不能装旧版', 'The phone already has a newer version of this app', 'スマホにはこのアプリの新しいバージョンが入っています。古いバージョンはインストールできません', '휴대폰에 이 앱의 더 새로운 버전이 있어 이전 버전을 설치할 수 없습니다'],
    ['手機上的同名 App 簽章不同，要先解除安裝舊的才能裝', '手机上的同名 App 签名不同，要先卸载旧的才能装', 'The phone has this app with a different signature; uninstall it first', '署名の異なる同じアプリが入っています。先にアンインストールしてください', '서명이 다른 같은 앱이 설치되어 있습니다. 먼저 제거하세요'],
    ['手機空間不足', '手机空间不足', 'The phone is out of storage space', 'スマホの空き容量が足りません', '휴대폰 저장 공간이 부족합니다'],
    ['這個 APK 不支援這支手機的處理器', '这个 APK 不支持这台手机的处理器', 'This APK does not support the phone’s processor', 'この APK はこのスマホのプロセッサに対応していません', '이 APK는 이 휴대폰의 프로세서를 지원하지 않습니다'],
    ['這個 APK 需要更新的 Android 版本', '这个 APK 需要更新的 Android 版本', 'This APK needs a newer version of Android', 'この APK にはより新しい Android が必要です', '이 APK에는 더 새로운 Android 버전이 필요합니다'],
    ['檔案不是有效的 APK', '文件不是有效的 APK', 'The file is not a valid APK', '有効な APK ではありません', '올바른 APK 파일이 아닙니다'],
    ['手機的 Download 資料夾裡同名檔案太多', '手机的 Download 文件夹里同名文件太多', 'Too many files with this name in the phone’s Download folder', 'スマホの Download フォルダに同じ名前のファイルが多すぎます', '휴대폰의 Download 폴더에 같은 이름의 파일이 너무 많습니다'],
    ['安裝逾時：手機可能在等你按「允許」', '安装超时：手机可能在等你按“允许”', 'The install timed out; the phone may be waiting for you to allow it', 'インストールがタイムアウトしました。スマホで許可を待っている可能性があります', '설치 시간이 초과되었습니다. 휴대폰에서 허용을 기다리고 있을 수 있습니다'],
    ['安裝失敗：{0}', '安装失败：{0}', 'Install failed: {0}', 'インストールに失敗しました：{0}', '설치 실패: {0}'],

    // Worker: agent actions
    ['讀取畫面元素失敗：{0}', '读取画面元素失败：{0}', 'Could not read the screen elements: {0}', '画面の要素を読み取れませんでした：{0}', '화면 요소를 읽지 못했습니다: {0}'],
    ['讀取畫面元素失敗：手機回傳的資料無法解析', '读取画面元素失败：手机返回的数据无法解析', 'Could not read the screen elements: the phone returned invalid data', '画面の要素を読み取れませんでした：スマホから届いたデータを解析できません', '화면 요소를 읽지 못했습니다: 휴대폰이 보낸 데이터를 해석할 수 없습니다'],
    ['讀取畫面元素失敗：手機上有其他自動化工具（例如 uiautomator）正在使用，請稍後再試', '读取画面元素失败：手机上有其他自动化工具（例如 uiautomator）正在使用，请稍后再试', 'Could not read the screen elements: another automation tool (such as uiautomator) is running on the phone. Try again later', '画面の要素を読み取れませんでした：別の自動化ツール（uiautomator など）がスマホで動作中です。後でやり直してください', '화면 요소를 읽지 못했습니다: 휴대폰에서 다른 자동화 도구(예: uiautomator)가 실행 중입니다. 나중에 다시 시도하세요'],
    ['找不到 bin/android-live-ui.dex，請重新安裝外掛。', '找不到 bin/android-live-ui.dex，请重新安装插件。', 'bin/android-live-ui.dex is missing. Reinstall the plugin.', 'bin/android-live-ui.dex が見つかりません。プラグインを再インストールしてください。', 'bin/android-live-ui.dex가 없습니다. 플러그인을 다시 설치하세요.'],
    ['bounds/center 為該畫面的像素座標，可直接用於 tap / swipe（同一個 display）。', 'bounds/center 为该画面的像素坐标，可直接用于 tap / swipe（同一个 display）。', 'bounds and center are pixel coordinates on this display; use them directly with tap and swipe on the same display.', 'bounds と center はこの画面のピクセル座標です。同じ display の tap / swipe にそのまま使えます。', 'bounds와 center는 해당 화면의 픽셀 좌표이며, 같은 display의 tap / swipe에 바로 쓸 수 있습니다.'],
    ['package name 太長', 'package name 太长', 'The package name is too long', 'パッケージ名が長すぎます', '패키지 이름이 너무 깁니다'],
    ['背景畫面的控制通道未連線', '后台画面的控制通道未连接', 'The control channel of the background screen is not connected', 'バックグラウンド画面の制御チャンネルが未接続です', '백그라운드 화면의 제어 채널이 연결되지 않았습니다'],
    ['手機上沒有安裝 {0}', '手机上没有安装 {0}', '{0} is not installed on the phone', '{0} はスマホにインストールされていません', '휴대폰에 {0}이(가) 설치되어 있지 않습니다'],
    ['座標 {0} 必須是數字', '坐标 {0} 必须是数字', 'Coordinate {0} must be a number', '座標 {0} は数値で指定してください', '좌표 {0}은(는) 숫자여야 합니다'],
    ['不支援的按鍵：{0}', '不支持的按键：{0}', 'Unsupported key: {0}', '対応していないキーです：{0}', '지원하지 않는 키: {0}'],
    ['文字不可為空', '文字不能为空', 'The text is empty', 'テキストが空です', '텍스트가 비어 있습니다'],
    ['文字輸入失敗：控制通道未連線或文字過長', '文字输入失败：控制通道未连接或文字过长', 'Could not type the text: the control channel is not connected, or the text is too long', '文字を入力できませんでした：制御チャンネルが未接続か、文字が長すぎます', '텍스트를 입력하지 못했습니다: 제어 채널이 연결되지 않았거나 텍스트가 너무 깁니다'],
    ['無效的 package name', '无效的 package name', 'Invalid package name', '無効なパッケージ名です', '잘못된 패키지 이름입니다'],
    ['未知操作類型：{0}', '未知操作类型：{0}', 'Unknown action: {0}', '不明な操作です：{0}', '알 수 없는 동작: {0}'],
    ['背景畫面沒有開啟，請先呼叫 open_background', '后台画面没有开启，请先调用 open_background', 'The background screen is not open; call open_background first', 'バックグラウンド画面が開いていません。先に open_background を呼び出してください', '백그라운드 화면이 열려 있지 않습니다. 먼저 open_background를 호출하세요'],

    // Worker: wireless
    ['這支手機目前沒有用 USB 連著', '这台手机当前没有用 USB 连着', 'This phone is not connected over USB', 'このスマホは USB で接続されていません', '이 휴대폰은 USB로 연결되어 있지 않습니다'],
    ['側邊欄已顯示無線連線面板。請使用者在手機打開「開發者選項 → 無線調試 → 使用二維碼配對裝置」掃描 QR 碼；配對完成後用 list_devices 確認。', '侧边栏已显示无线连接面板。请用户在手机打开“开发者选项 → 无线调试 → 使用二维码配对设备”扫描二维码；配对完成后用 list_devices 确认。', 'The sidebar shows the wireless connection panel. Ask the user to open Developer options → Wireless debugging → Pair device with QR code on the phone and scan the code; then check with list_devices.', 'サイドバーにワイヤレス接続パネルを表示しました。スマホの「開発者向けオプション → ワイヤレス デバッグ → QR コードによるデバイスのペア設定」で QR コードを読み取るようユーザーに伝え、完了後に list_devices で確認してください。', '사이드바에 무선 연결 패널이 표시되었습니다. 사용자에게 휴대폰의 ‘개발자 옵션 → 무선 디버깅 → QR 코드로 기기 페어링’에서 QR 코드를 스캔하도록 안내하고, 완료되면 list_devices로 확인하세요.'],
    ['側邊欄已顯示無線連線面板。這台電腦不能顯示 QR 碼：請使用者在手機打開「開發者選項 → 無線調試 → 使用配對碼配對裝置」，把畫面上的 IP、埠號和配對碼填進面板；配對完成後用 list_devices 確認。', '侧边栏已显示无线连接面板。这台电脑不能显示二维码：请用户在手机打开“开发者选项 → 无线调试 → 使用配对码配对设备”，把画面上的 IP、端口和配对码填进面板；配对完成后用 list_devices 确认。', 'The sidebar shows the wireless connection panel. This computer cannot show a QR code: ask the user to open Developer options → Wireless debugging → Pair device with pairing code on the phone and enter the IP address, port and pairing code in the panel; then check with list_devices.', 'サイドバーにワイヤレス接続パネルを表示しました。このパソコンでは QR コードを表示できません。スマホで「開発者向けオプション → ワイヤレス デバッグ → ペア設定コードによるデバイスのペア設定」を開き、表示された IP アドレス、ポート、ペア設定コードをパネルに入力するようユーザーに案内してください。完了したら list_devices で確認します。', '사이드바에 무선 연결 패널을 표시했습니다. 이 컴퓨터에서는 QR 코드를 표시할 수 없습니다. 휴대폰에서 개발자 옵션 → 무선 디버깅 → 페어링 코드로 기기 페어링을 열고 화면의 IP, 포트, 페어링 코드를 패널에 입력하도록 사용자에게 안내하세요. 완료되면 list_devices로 확인하세요.'],
    ['位址格式不正確：「{0}」，請輸入像 192.168.1.20:5555 這樣的 IP 和埠號', '地址格式不正确：“{0}”，请输入像 192.168.1.20:5555 这样的 IP 和端口', '“{0}” is not a valid address. Enter an IP address and port such as 192.168.1.20:5555', 'アドレスの形式が正しくありません：「{0}」。192.168.1.20:5555 のように IP アドレスとポートを入力してください', '주소 형식이 올바르지 않습니다: ‘{0}’. 192.168.1.20:5555처럼 IP와 포트를 입력하세요'],
    ['手機還沒允許這台電腦除錯：請在手機上點「允許」，再連線一次', '手机还没允许这台电脑调试：请在手机上点“允许”，再连接一次', 'The phone has not allowed debugging from this computer. Tap Allow on the phone, then connect again', 'スマホがこのパソコンからのデバッグを許可していません。スマホで「許可」をタップして、もう一度接続してください', '휴대폰이 아직 이 컴퓨터의 디버깅을 허용하지 않았습니다. 휴대폰에서 ‘허용’을 누르고 다시 연결하세요'],
    ['連線到 {0} 後，手機沒有回應（狀態：{1}）', '连接到 {0} 后，手机没有响应（状态：{1}）', 'Connected to {0}, but the phone did not respond (state: {1})', '{0} に接続しましたが、スマホが応答しません（状態：{1}）', '{0}에 연결했지만 휴대폰이 응답하지 않습니다(상태: {1})'],
    ['不在裝置清單中', '不在设备列表中', 'not in the device list', 'デバイス一覧にありません', '기기 목록에 없음'],
    ['連不到 {0}：請確認手機和這台電腦連在同一個 Wi-Fi，而且手機的無線調試已開啟（或先用 USB 改用 Wi-Fi）', '连不到 {0}：请确认手机和这台电脑连在同一个 Wi-Fi，而且手机的无线调试已开启（或先用 USB 改用 Wi-Fi）', 'Cannot reach {0}. Check that the phone and this computer are on the same Wi-Fi and that Wireless debugging is on (or prepare Wi-Fi over USB first)', '{0} に接続できません。スマホとこのパソコンが同じ Wi-Fi にあり、ワイヤレス デバッグがオンになっているか確認してください（または先に USB で Wi-Fi を準備してください）', '{0}에 연결할 수 없습니다. 휴대폰과 이 컴퓨터가 같은 Wi-Fi에 있고 무선 디버깅이 켜져 있는지 확인하세요(또는 먼저 USB로 Wi-Fi를 준비하세요)'],
    ['無法連線到 {0}：{1}。請確認手機和電腦在同一個 Wi-Fi', '无法连接到 {0}：{1}。请确认手机和电脑在同一个 Wi-Fi', 'Could not connect to {0}: {1}. Check that the phone and the computer are on the same Wi-Fi', '{0} に接続できませんでした：{1}。スマホとパソコンが同じ Wi-Fi にあるか確認してください', '{0}에 연결하지 못했습니다: {1}. 휴대폰과 컴퓨터가 같은 Wi-Fi에 있는지 확인하세요'],
    ['沒有回應', '没有响应', 'no response', '応答なし', '응답 없음'],
    ['手機目前沒有連上 Wi-Fi，請先讓手機連到和這台電腦相同的 Wi-Fi', '手机当前没有连上 Wi-Fi，请先让手机连到和这台电脑相同的 Wi-Fi', 'The phone is not on Wi-Fi. Connect it to the same Wi-Fi as this computer first', 'スマホが Wi-Fi に接続されていません。先にこのパソコンと同じ Wi-Fi に接続してください', '휴대폰이 Wi-Fi에 연결되어 있지 않습니다. 먼저 이 컴퓨터와 같은 Wi-Fi에 연결하세요'],
    ['配對成功，但找不到手機的連線位址：請輸入手機「無線調試」頁面上的「IP 地址和埠」直接連線', '配对成功，但找不到手机的连接地址：请输入手机“无线调试”页面上的“IP 地址和端口”直接连接', 'Paired, but the phone’s address was not found. Connect with the “IP address & Port” shown on the phone’s Wireless debugging page', 'ペア設定は成功しましたが、スマホのアドレスが見つかりません。スマホの「ワイヤレス デバッグ」画面にある「IP アドレスとポート」を入力して接続してください', '페어링했지만 휴대폰의 연결 주소를 찾지 못했습니다. 휴대폰의 ‘무선 디버깅’ 화면에 있는 ‘IP 주소 및 포트’로 직접 연결하세요'],
    ['配對位址要含埠號，例如 192.168.1.20:37099（在手機「使用配對碼配對裝置」的畫面上）', '配对地址要含端口，例如 192.168.1.20:37099（在手机“使用配对码配对设备”的画面上）', 'The pairing address needs a port, e.g. 192.168.1.20:37099 (shown under “Pair device with pairing code” on the phone)', 'ペア設定用アドレスにはポートが必要です（例：192.168.1.20:37099）。スマホの「ペア設定コードによるデバイスのペア設定」に表示されます', '페어링 주소에는 포트가 필요합니다(예: 192.168.1.20:37099). 휴대폰의 ‘페어링 코드로 기기 페어링’ 화면에 있습니다'],
    ['配對碼格式不正確', '配对码格式不正确', 'The pairing code is not valid', 'ペア設定コードの形式が正しくありません', '페어링 코드 형식이 올바르지 않습니다'],
    ['配對失敗：{0}。配對碼只在手機畫面開著時有效，請重新產生一次', '配对失败：{0}。配对码只在手机画面开着时有效，请重新生成一次', 'Pairing failed: {0}. The code only works while the phone shows it; get a new one', 'ペア設定に失敗しました：{0}。コードはスマホに表示されている間だけ有効です。もう一度作成してください', '페어링 실패: {0}. 코드는 휴대폰 화면에 표시되는 동안만 유효합니다. 새로 만드세요'],
    ['掃碼配對目前只支援 macOS，請改用配對碼', '扫码配对目前只支持 macOS，请改用配对码', 'QR code pairing works only on macOS for now. Use a pairing code instead', 'QR コードでのペア設定は現在 macOS のみ対応しています。ペア設定コードを使ってください', 'QR 코드 페어링은 현재 macOS에서만 지원됩니다. 페어링 코드를 사용하세요'],
    ['無法產生 QR 碼：{0}', '无法生成二维码：{0}', 'Could not create the QR code: {0}', 'QR コードを作成できませんでした：{0}', 'QR 코드를 만들 수 없습니다: {0}'],
    ['沒有輸出', '没有输出', 'no output', '出力がありません', '출력 없음'],
    ['手機已掃碼，正在配對…', '手机已扫码，正在配对…', 'Code scanned; pairing…', 'QR コードを読み取りました。ペア設定しています…', '코드를 스캔했습니다. 페어링하는 중…'],
    ['配對失敗：{0}', '配对失败：{0}', 'Pairing failed: {0}', 'ペア設定に失敗しました：{0}', '페어링 실패: {0}'],
    ['配對成功，正在連線…', '配对成功，正在连接…', 'Paired; connecting…', 'ペア設定が完了しました。接続しています…', '페어링했습니다. 연결하는 중…'],
    ['QR 碼已過期，請重新產生', '二维码已过期，请重新生成', 'The QR code has expired; create a new one', 'QR コードの有効期限が切れました。作り直してください', 'QR 코드가 만료되었습니다. 다시 만드세요'],
    ['等待手機掃碼…', '等待手机扫码…', 'Waiting for the phone to scan…', 'スマホでの読み取りを待っています…', '휴대폰에서 스캔하기를 기다리는 중…']
  ];

  const table = new Map(ROWS.map((row) => [row[0], row]));
  let column = LOCALES.indexOf('en');

  function setLocale(locale) {
    const index = LOCALES.indexOf(locale);
    column = index < 0 ? LOCALES.indexOf('en') : index;
  }

  function currentLocale() {
    return LOCALES[column];
  }

  function t(text, ...values) {
    const row = table.get(text);
    return (row ? row[column] : text).replace(/\{(\d)\}/g, (_match, index) => String(values[index]));
  }

  // Translates the text and the label attributes written in a page's HTML.
  function localizeDocument(doc) {
    doc.documentElement.lang = currentLocale();
    doc.title = t(doc.title);
    const walker = doc.createTreeWalker(doc.body, 4 /* NodeFilter.SHOW_TEXT */);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.nodeValue.trim();
      if (table.has(text)) node.nodeValue = t(text);
    }
    for (const el of doc.querySelectorAll('[title], [aria-label], [placeholder], [alt]')) {
      for (const name of ['title', 'aria-label', 'placeholder', 'alt']) {
        if (table.has(el.getAttribute(name))) el.setAttribute(name, t(el.getAttribute(name)));
      }
    }
  }

  return { LOCALES, ROWS, setLocale, currentLocale, t, localizeDocument };
});
