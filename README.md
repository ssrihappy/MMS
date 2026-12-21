# MMS · My Mail Secretary

MMS는 메일에서 회신할 내용과 할 일을 찾아 브리핑으로 보여 주는 개인용 앱입니다. 메일 계정 없이도 할 일, 캘린더, Markdown 메모를 쓸 수 있습니다. Windows PC 또는 Linux 컨테이너에서 서버를 실행하고 브라우저로 접속합니다.

## npm으로 설치하기

Node.js 24.2 이상과 npm이 있는 Linux PC 또는 LXC에서 실행합니다. 설치할 때는 GitHub 릴리스의 패키지 주소를 사용합니다.

```sh
npm install -g https://github.com/ssrihappy/MMS/releases/download/v0.2.7/mms-mail-secretary-0.2.7.tgz
mms start
```

다음부터는 `mms start`만 실행합니다. 같은 PC에서는 브라우저로 `http://127.0.0.1:4317`을 엽니다. LXC에 설치했다면 접속할 PC에서 아래의 SSH 터널을 먼저 엽니다. 새 LXC에 Node.js와 npm을 준비하는 방법과 전역 설치 권한 오류(`EACCES`) 해결 방법은 [npm 설치 안내](docs/INSTALL.md#npm으로-설치하고-실행하기)에서 확인할 수 있습니다.

## 환경별 설치

| 환경 | 시작 방법 |
| --- | --- |
| Windows x64 | 릴리스의 `MMS-Setup-0.2.7-windows-x64.exe`를 실행하고 시작 메뉴에서 **MMS 시작**을 선택합니다. Node.js와 화면 파일이 포함되어 있습니다. |
| Debian·Ubuntu LXC | 아래의 서비스 설치 명령으로 Node.js와 MMS를 함께 설치하면 컨테이너를 시작할 때마다 MMS가 실행됩니다. |
| 일반 Linux | 위의 `npm install -g` 명령으로 설치하고 `mms start`로 실행합니다. |
| 소스에서 실행 | Node.js 24.2 이상에서 `npm ci`, `npm run build`, `npm start`를 차례로 실행합니다. |

첫 실행 때 전용 데이터 폴더에 SQLite 저장소를 만듭니다. 초기 표시 이름은 **사용자**이며 메일, 계정, 초안, 일정, 할 일과 메모는 모두 0건입니다.

[배포 파일](https://github.com/ssrihappy/MMS/releases) · [Windows 및 LXC 설치 안내](docs/INSTALL.md) · [설치 경로와 데이터 폴더 확인하기](docs/INSTALL.md#설치-경로-확인하기) · [화면으로 보는 사용법](docs/USAGE.md)

### Proxmox LXC에 바로 설치

Debian 12·13 또는 Ubuntu 22.04·24.04 기반의 systemd 컨테이너(x86-64, ARM64)에서 사용할 수 있습니다. Proxmox 웹 화면에서 **설치할 컨테이너 → 콘솔**을 열고 `root`로 다음 명령을 실행합니다.

```sh
apt-get update && apt-get install -y ca-certificates curl xz-utils libstdc++6 &&
curl -fsSL https://raw.githubusercontent.com/ssrihappy/MMS/v0.2.7/packaging/linux/install-lxc.sh -o /root/install-mms-lxc.sh &&
sh /root/install-mms-lxc.sh
```

설치기는 Node.js와 MMS의 SHA-256을 확인한 다음 `mms-lxc` 서비스를 시작합니다. 마지막에 `MMS 0.2.7 is ready`가 표시됩니다. 컨테이너에서 `hostname -I`로 IP 주소를 확인합니다.

**접속할 PC**의 PowerShell 또는 터미널에서 `USER`와 `LXC_IP`를 컨테이너의 SSH 로그인 계정과 IP 주소로 바꿔 실행합니다.

```sh
ssh -o ExitOnForwardFailure=yes -N -L 127.0.0.1:4317:127.0.0.1:4317 USER@LXC_IP
```

터널을 열어 둔 상태에서 PC 브라우저로 `http://127.0.0.1:4317`을 엽니다. SSH 계정 만들기, 서비스 상태 확인, 백업 방법은 [LXC 설치 안내](docs/INSTALL.md#proxmox-lxc에-설치하고-자동으로-시작하기)에서 확인할 수 있습니다.

### 서버에서 AI 계정 연결

**설정 및 연결 → AI 모델 설정 → 연결 설정**에서 시작합니다. ChatGPT는 PC 브라우저에서 승인합니다. 승인 후 PC의 루프백 주소에서 연결 오류가 나면 그 탭의 전체 주소를 MMS에 붙여넣고 **서버에서 로그인 완료**를 누릅니다.

Claude와 Gemini(Antigravity)는 서버의 MMS 실행 계정에서 로그인합니다. npm 설치본은 SSH 터미널에서 `mms login claude` 또는 `mms login agy`를 실행합니다. LXC 서비스 설치본은 연결 설정에서 **root로 SSH 접속한 경우**를 펼쳐 해당 명령을 복사할 수 있습니다. [공급자별 로그인과 화면 예시](docs/USAGE.md#서버에서-ai-계정-연결)

## 주요 기능

![메일 계정 연결 전의 오늘의 브리핑](docs/images/briefing.png)

- Mailplug, Gmail, 네이버 메일의 수신 계정과 발신 계정을 선택합니다.
- 오늘의 브리핑에서 회신할 메일을 보고 할 일, 일정, 초안으로 이어서 작업합니다.
- 받은 메일 상세에서 **한국어로 번역**을 누르면 제목과 본문을 한국어로 읽고 원문으로 돌아갈 수 있습니다.
- Mailplug 받은메일함은 POP3(995) 또는 IMAP(993), 보낸메일함은 IMAP으로 30초마다 조회합니다. 앱 비밀번호는 **설정 및 연결 → 메일 계정 → 재인증**에서 입력합니다.
- **초안 작성**에서 **임시보관함에 저장**을 누릅니다. MMS에서 내용을 편집하고 **수정 후 임시보관함에 재저장**을 누르면 같은 발신 계정의 IMAP으로 수정본을 저장합니다. Mailplug 웹메일에서는 최종 확인하고 발송합니다. **보낸메일함 → 전체**에서 실제 발송 내역을 확인합니다. [메일 설정과 발송 방법](docs/USAGE.md#mailplug-수신과-보낸메일함-동기화)
- 메모장에 Markdown을 작성하고 변경 전 버전을 불러옵니다.
- AI를 연결하면 분류, 작성·번역, 기타 업무에 사용할 모델을 각각 지정할 수 있습니다.

## 업데이트와 사용설명서

Windows에서 **MMS 시작**을 누르면 서버가 시작되기 전에 GitHub의 최신 정식 버전을 확인합니다. 업데이트를 가져올 수 없으면 설치된 버전으로 열립니다.

LXC와 CLI에서는 **설정 및 연결 → 프로그램 업데이트 → 최신 업데이트 확인**을 누르세요. 새 버전이 있으면 **업데이트 후 재시작**을 눌러 설치합니다. 서버가 새 버전으로 기동하면 화면이 다시 열립니다.

0.2.7부터 **설정 및 연결 → 서버 저장 공간**에서 서비스가 쓸 수 있는 공간과 메일 DB, 업무·계정 DB, 업데이트 폴더의 크기를 확인합니다. 기존 원문과 첨부파일을 삭제 없이 압축하려면 **저장 공간 최적화**를 누릅니다. 압축한 원문을 읽으려면 MMS 0.2.7 이상이 필요합니다. [업데이트할 공간이 부족할 때](docs/INSTALL.md#서버-저장-공간-확인하기)

[사용설명서 PDF](public/MMS-Guide-ko.pdf)는 설정 화면에서도 내려받을 수 있습니다. v0.1.6 이하에서는 새 설치 파일 또는 해당 환경의 설치 명령으로 한 번 업그레이드해야 업데이트 버튼이 생깁니다.

## 개발 및 패키징

```sh
npm ci
npm run build
npm test
node packaging/guide.mjs --pdf
npm run release:cli
```

브라우저 테스트와 PDF 생성에는 Google Chrome이 필요합니다. 안내서를 갱신할 때는 `artifacts/MMS-Guide-ko.pdf`를 확인한 뒤 `public/MMS-Guide-ko.pdf`에 복사하고 패키지를 빌드합니다. Windows 설치 파일은 x64 Windows에서 서명된 Node.js와 NSIS 3를 사용해 만듭니다. 다음 명령은 CLI 패키지와 EXE를 `artifacts/`에 생성합니다.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\packaging\windows\build.ps1 -MakeNSIS 'C:\Program Files (x86)\NSIS\makensis.exe'
```

패키징 스크립트는 새 임시 폴더에서 화면을 빌드하고 잠금 파일로 런타임 의존성을 설치합니다. 운영 중인 데이터 폴더는 배포에 사용하지 않습니다. Windows 설치본은 사용자별 DPAPI로 자격증명을 보호합니다. Linux에서는 메일 앱 비밀번호를 설치별 키로 암호화해 보관합니다. ChatGPT는 서버를 재시작한 후 다시 인증합니다.

