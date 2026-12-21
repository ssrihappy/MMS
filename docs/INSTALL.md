# MMS 설치하기

Linux PC와 LXC에서는 npm으로 MMS를 설치할 수 있습니다. 새 Debian·Ubuntu LXC에 Node.js를 함께 설치하고 부팅할 때마다 MMS를 실행하려면 아래의 **Proxmox LXC에 설치하고 자동으로 시작하기**를 따릅니다. Windows에서는 설치 파일을 사용할 수 있습니다. [릴리스 다운로드](https://github.com/ssrihappy/MMS/releases)

## npm으로 설치하고 실행하기

Linux PC의 터미널이나 LXC 콘솔에서 `node --version`과 `npm --version`을 확인합니다. Node.js 24.2 이상과 npm이 필요합니다. [Node.js 다운로드](https://nodejs.org/en/download)

GitHub에 배포한 MMS 0.2.7 패키지를 설치합니다.

```sh
npm install -g https://github.com/ssrihappy/MMS/releases/download/v0.2.7/mms-mail-secretary-0.2.7.tgz
```

`mms --version`으로 `0.2.7`이 표시되면 설치가 완료된 것입니다. 서버를 시작합니다.

```sh
mms start
```

같은 PC에서는 브라우저로 `http://127.0.0.1:4317`을 엽니다. 원격 LXC에 설치했다면 아래 **3. PC 브라우저에서 접속**에 따라 PC에서 SSH 터널을 열고 같은 주소에 접속합니다.

서버를 멈추려면 `mms start`를 실행한 터미널에서 `Ctrl+C`를 누릅니다. 다음에 사용할 때는 같은 계정으로 `mms start`를 실행합니다.

### 새 LXC에 Node.js와 npm 준비하기

Debian·Ubuntu LXC에서 `node`나 `npm`을 찾을 수 없거나 Node.js 버전이 24.2보다 낮을 때 이 단계를 진행합니다. `curl`이 없으면 컨테이너 콘솔에서 `root`로 설치합니다.

```sh
apt-get update && apt-get install -y ca-certificates curl
```

**MMS를 실행할 사용자**의 Bash 터미널에서 nvm으로 Node.js 24와 npm을 설치합니다. nvm과 Node.js는 이 사용자의 홈 폴더에 설치됩니다. [nvm 설치 안내](https://github.com/nvm-sh/nvm/tree/v0.41.0#installing-and-updating)

```sh
export NVM_DIR="$HOME/.nvm"
mkdir -p "$NVM_DIR" &&
curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.41.0/install.sh -o "$HOME/install-nvm.sh" &&
bash "$HOME/install-nvm.sh" &&
. "$NVM_DIR/nvm.sh" &&
nvm install 24
```

`node --version`이 `v24.`로 시작하고 `npm --version`이 버전을 출력하면 같은 터미널에서 위의 MMS 설치 명령을 실행합니다.

### 전역 설치 중 EACCES가 표시될 때

현재 사용자의 홈 폴더에 설치합니다.

```sh
npm install -g --prefix "$HOME/.local" https://github.com/ssrihappy/MMS/releases/download/v0.2.7/mms-mail-secretary-0.2.7.tgz
export PATH="$HOME/.local/bin:$PATH"
mms start
```

새 터미널에서도 `mms`를 쓰려면 위의 `export PATH` 한 줄을 셸 설정 파일에 추가합니다. 실행 파일을 전체 경로로 지정해도 됩니다.

```sh
"$HOME/.local/bin/mms" start
```

## 설치 경로 확인하기

LXC에 설치했다면 해당 컨테이너의 콘솔을 엽니다. npm 명령은 MMS를 설치한 사용자로 실행합니다. 전역 설치 명령인 `npm install -g`는 어느 작업 폴더에서든 실행할 수 있습니다.

| 설치 방법 | MMS 프로그램 폴더 | 첫 실행 시 기본 데이터 폴더 |
| --- | --- | --- |
| Linux 또는 LXC에서 `npm install -g` | `$(npm root -g)/mms-mail-secretary` | `~/.local/share/mms` |
| Linux에서 `--prefix "$HOME/.local"`로 설치 | `~/.local/lib/node_modules/mms-mail-secretary` | `~/.local/share/mms` |
| LXC 설치기로 `mms-lxc.service` 등록 | `/opt/mms-lxc/` 아래 버전별 폴더의 `app/` | `/var/lib/mms` |
| Windows EXE 설치 | `%LOCALAPPDATA%\Programs\MMS\app` | `%LOCALAPPDATA%\MMS\data` |
| 소스에서 `npm start` | 복제한 저장소의 `package.json`이 있는 폴더 | 저장소의 `data/` |

### Linux에서 npm 설치 위치 찾기

`npm install -g`로 설치했다면 아래 세 줄이 차례로 **실행 명령의 위치**, **명령이 가리키는 실제 파일**(`bin/mms.mjs`), **패키지 폴더**를 보여 줍니다. nvm을 사용한다면 설치할 때 사용한 Node.js 버전을 먼저 선택합니다.

```sh
command -v mms
readlink -f "$(command -v mms)"
ls -d "$(npm root -g)/mms-mail-secretary"
```

설치할 때만 `--prefix "$HOME/.local"`을 지정했다면 실행 명령은 `~/.local/bin/mms`입니다. 그 설치의 패키지 폴더는 다음 명령으로 확인합니다. [npm 전역 설치 폴더 안내](https://docs.npmjs.com/cli/v11/configuring-npm/folders/)

```sh
ls -d "$(npm root -g --prefix "$HOME/.local")/mms-mail-secretary"
```

### 프로그램과 데이터를 원하는 폴더에 두기

예를 들어 Linux에서 프로그램을 `~/apps/mms` 아래에 설치하고 메일과 메모를 `~/mms-data`에 저장하려면 다음 두 줄을 실행합니다.

```sh
npm install -g --prefix "$HOME/apps/mms" https://github.com/ssrihappy/MMS/releases/download/v0.2.7/mms-mail-secretary-0.2.7.tgz
"$HOME/apps/mms/bin/mms" start --data-dir "$HOME/mms-data"
```

다시 시작할 때는 두 번째 줄을 사용합니다. Linux CLI는 `--data-dir`을 우선 적용하고, 생략하면 `MMS_DATA_DIR`을 사용합니다. 둘 다 지정하지 않았을 때 `XDG_DATA_HOME`이 절대 경로이면 그 아래의 `mms/`를 사용하고, 그 외에는 `~/.local/share/mms`를 사용합니다.

데이터 폴더에는 첫 실행 후 `mms.sqlite`, `workspace.sqlite`, `accounts.sqlite`가 생깁니다. 빈 폴더를 지정하면 새 데이터베이스로 시작합니다. 기존 기록을 옮기려면 서버를 멈추고 데이터 폴더 전체를 새 위치에 복사한 뒤 그 경로로 시작합니다.

### LXC 서비스 또는 Windows 설치본의 실제 경로 찾기

LXC 설치기를 사용했다면 컨테이너 콘솔에서 다음 명령을 실행합니다. `FragmentPath`는 서비스 파일 `/etc/systemd/system/mms-lxc.service`를 가리킵니다. `ExecStart`에는 서비스가 시작할 때 쓰는 Node.js와 MMS의 전체 경로 및 `--data-dir` 값이 표시됩니다.

```sh
systemctl show mms-lxc.service -p FragmentPath -p ExecStart
ls -ld /var/lib/mms
```

예를 들어 x86-64용 MMS 0.2.7의 프로그램 폴더는 `/opt/mms-lxc/mms-0.2.7-node-24.23.0-x64/app/`입니다. Proxmox 호스트에서 데이터 폴더를 확인하려면 `pct exec 101 -- ls -ld /var/lib/mms`의 `101`을 해당 컨테이너 번호로 바꿔 실행합니다.

Windows EXE로 설치했다면 PowerShell에서 다음 명령으로 설치기가 등록한 폴더를 확인합니다. 프로그램 파일은 그 아래의 `app`에 있습니다.

```powershell
Get-ItemPropertyValue -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\MMS-MailSecretary' -Name InstallLocation
```

데이터 폴더를 열려면 MMS를 한 번 시작한 뒤 파일 탐색기 주소창에 `%LOCALAPPDATA%\MMS\data`를 입력합니다. Windows에서 `MMS_DATA_DIR`을 설정했다면 그 경로를 엽니다.

## Proxmox LXC에 설치하고 자동으로 시작하기

### 1. 컨테이너 콘솔 열기

Debian 12·13 또는 Ubuntu 22.04·24.04 기반의 x86-64 또는 ARM64 컨테이너를 준비합니다. 컨테이너 안에서 systemd가 실행되고 배포판의 패키지 저장소에 접근할 수 있어야 합니다. 설치 파일은 GitHub와 nodejs.org에서 HTTPS로 내려받습니다.

Proxmox 웹 화면에서 **설치할 컨테이너 → 콘솔**을 열고 `root`로 로그인합니다. Proxmox 호스트의 셸을 사용한다면 먼저 `pct list`로 컨테이너 번호를 확인합니다. 예를 들어 101번 컨테이너가 꺼져 있으면 `pct start 101`로 시작한 뒤 `pct enter 101`을 실행합니다. 이후 설치 명령은 모두 **컨테이너 안에서** 실행합니다.

### 2. MMS 서비스 설치

```sh
apt-get update && apt-get install -y ca-certificates curl xz-utils libstdc++6 &&
curl -fsSL https://raw.githubusercontent.com/ssrihappy/MMS/v0.2.7/packaging/linux/install-lxc.sh -o /root/install-mms-lxc.sh &&
sh /root/install-mms-lxc.sh
```

설치기는 Node.js 24.23.0 실행 파일과 라이선스, MMS 0.2.7 패키지의 SHA-256을 확인합니다. 같은 아키텍처와 버전의 Node.js 실행 파일이 설치되어 있고 검증을 통과하면 재사용합니다. 프로그램은 `/opt/mms-lxc`에 설치하고, `mms-lxc` 전용 사용자로 서비스를 시작합니다. 처음 설치하면 `/var/lib/mms`에 빈 데이터베이스를 만듭니다. 설치가 끝나면 `MMS 0.2.7 is ready at http://127.0.0.1:4317`이 표시됩니다.

```sh
systemctl is-enabled mms-lxc
systemctl is-active mms-lxc
curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:4317/api/state
hostname -I
```

앞의 세 명령은 차례로 `enabled`, `active`, `200`을 출력합니다. 마지막 줄에서 PC가 연결할 수 있는 컨테이너 IP 주소를 확인합니다. 호스트를 켤 때 컨테이너도 자동 시작하려면 Proxmox의 **컨테이너 → 옵션 → 부팅 시 시작** 항목을 켭니다.

### 3. PC 브라우저에서 접속

MMS는 컨테이너 내부의 `127.0.0.1:4317`에서 수신합니다. SSH로 컨테이너에 로그인할 수 있다면 바로 아래의 PC 명령을 실행합니다. 새 컨테이너에 SSH 서버와 로그인 계정이 필요할 때만 다음을 **컨테이너 콘솔**에서 실행합니다. `mmsuser`는 예시 계정 이름입니다.

```sh
apt-get install -y openssh-server && systemctl enable --now ssh
adduser mmsuser
```

**접속할 PC**에서 PowerShell 또는 터미널을 엽니다. `USER`를 컨테이너의 SSH 로그인 계정 이름으로, `LXC_IP`를 앞에서 확인한 IP 주소로 바꿉니다. SSH 키를 사용하는 컨테이너에서는 해당 로그인 계정에 공개 키를 등록해 둡니다.

```sh
ssh -o ExitOnForwardFailure=yes -N -L 127.0.0.1:4317:127.0.0.1:4317 USER@LXC_IP
```

로그인 후 터미널을 열어 둔 채 PC 브라우저에서 `http://127.0.0.1:4317`을 엽니다. **오늘의 브리핑**이 보이면 설치가 끝났습니다. PC에서 터널을 닫아도 컨테이너의 서비스는 계속 실행됩니다. 다음에 접속할 때는 PC에서 SSH 명령만 다시 실행합니다.

PC에서 4317번 포트를 이미 사용한다면 다음과 같이 PC 쪽에 14317번을 지정합니다. PC에서 `http://127.0.0.1:14317`을 열면 메일과 설정을 같은 서버에서 사용할 수 있습니다. ChatGPT 승인 후 콜백은 서버에서 사용 중인 4317번을 가리키므로 필요하면 **서버에서 로그인 완료**를 사용합니다.

```sh
ssh -o ExitOnForwardFailure=yes -N -L 127.0.0.1:14317:127.0.0.1:4317 USER@LXC_IP
```

### LXC에 AI 로그인 도구 설치

ChatGPT 로그인은 MMS에 포함되어 있습니다. Claude 또는 Gemini를 사용하려면 해당 CLI를 서비스 계정에 설치합니다. 컨테이너의 root 셸에서 사용할 도구의 명령을 실행합니다. [Claude Code 설치](https://code.claude.com/docs/en/setup) · [Antigravity CLI 설치](https://antigravity.google/docs/getting-started/)

```sh
runuser -u mms-lxc -- env HOME=/var/lib/mms bash -c 'set -o pipefail; cd "$HOME" && curl -fsSL https://claude.ai/install.sh | bash'
runuser -u mms-lxc -- env HOME=/var/lib/mms bash -c 'set -o pipefail; cd "$HOME" && curl -fsSL https://antigravity.google/cli/install.sh | bash'
```

PC에서 `ssh -t USER@LXC_IP`로 대화형 터미널을 엽니다. LXC 설치본의 명령은 `/opt/mms-lxc/bin/mms`에 있습니다. 아래 명령은 root 셸에서 선택한 서비스에 로그인합니다. 일반 SSH 계정에 관리 권한이 있으면 `runuser` 앞에 `sudo`를 붙입니다.

```sh
runuser -u mms-lxc -- env SSH_CONNECTION="$SSH_CONNECTION" SSH_TTY="$SSH_TTY" /opt/mms-lxc/bin/mms login claude
runuser -u mms-lxc -- env SSH_CONNECTION="$SSH_CONNECTION" SSH_TTY="$SSH_TTY" /opt/mms-lxc/bin/mms login agy
```

npm으로 설치한 경우에는 MMS를 실행하는 계정에서 `mms login claude` 또는 `mms login agy`를 실행합니다. 별도 데이터 폴더를 쓰면 서버 시작 때와 같이 `--data-dir PATH`를 붙입니다. 승인 후 MMS에서 **로그인 확인**을 누릅니다. [화면으로 보는 서버 로그인](USAGE.md#서버에서-ai-계정-연결)

### HTTPS 역방향 프록시를 사용하는 경우

SSH 터널만 사용한다면 기본 설정으로 접속합니다. 로그인으로 접근을 제한하는 HTTPS 프록시가 이미 있으면 MMS 프로세스의 `MMS_PUBLIC_ORIGIN`에 브라우저가 여는 정확한 HTTPS 출처(예: `https://mms.example.org`)를 설정합니다. 프록시는 인증된 요청을 `http://127.0.0.1:4317`로 전달하고 브라우저의 `Host`와 `Origin`을 유지해야 합니다. 이 변수는 허용할 출처를 지정합니다. 프록시의 사용자 인증도 함께 설정하세요.

LXC 서비스에서는 `systemctl edit mms-lxc`로 아래 내용을 저장하고 `systemctl restart mms-lxc`로 적용합니다. 도메인은 자신의 주소로 바꿉니다.

```ini
[Service]
Environment=MMS_PUBLIC_ORIGIN=https://mms.example.org
```

### 서비스 관리와 백업

| 작업 | 컨테이너 콘솔에서 실행할 명령 |
| --- | --- |
| 서비스 상태 확인 | `systemctl status mms-lxc --no-pager` |
| 최근 로그 50줄 확인 | `journalctl -u mms-lxc -n 50 --no-pager` |
| 중지 또는 시작 | `systemctl stop mms-lxc` 또는 `systemctl start mms-lxc` |
| 재시작 | `systemctl restart mms-lxc` |

같은 버전의 설치 명령을 다시 실행해도 `/var/lib/mms`의 데이터는 유지됩니다. 백업하려면 서비스를 중지하고 이 폴더 전체를 비공개 백업 위치에 복사한 뒤 서비스를 다시 시작합니다. Linux에서 메일 앱 비밀번호는 `accounts.sqlite`에 암호화됩니다. 함께 생성되는 `accounts.key`는 서비스 사용자만 읽을 수 있는 키입니다. 복구할 때 두 파일을 같은 백업에서 복원합니다. 서버 재시작 후 ChatGPT는 다시 로그인합니다.

### 기존 설치본 업데이트

**설정 및 연결 → 프로그램 업데이트 → 최신 업데이트 확인 → 0.2.7 업데이트 후 재시작**을 누릅니다. 다시 열린 화면에서 현재 버전을 확인합니다. 설치기를 다시 실행할 필요가 없습니다. 공간이 부족하면 [서버 저장 공간 확인하기](#서버-저장-공간-확인하기)를 먼저 읽어 보세요.

정상 기동 후 MMS는 현재 업데이트와 직전 버전을 남겨 두고 더 오래된 업데이트 중 배포본과 파일이 일치하는 폴더만 정리합니다. 별도 파일이 있거나 내용이 바뀐 폴더, 링크, 최초 설치 위치는 그대로 둡니다. 기존 LXC 설치기의 프로그램과 Node.js는 최초 설치 위치에 남습니다.

0.2.7부터 새로 저장하는 원문은 무손실 압축할 수 있습니다. 이 원문과 첨부파일을 열려면 0.2.7 이상이 필요합니다. 이전 버전으로 직접 되돌릴 계획이 있다면 업데이트 전의 데이터 폴더 전체를 별도 저장소에 백업해 두세요.

## npm으로 오프라인 설치하기

오프라인으로 설치하려면 인터넷이 되는 PC에서 아래 첫 번째 명령으로 패키지를 받은 뒤 설치할 Linux에 복사합니다. 해당 파일이 있는 폴더에서 두 번째 명령부터 실행합니다. 패키지에는 화면과 실행에 필요한 의존성이 포함되어 있습니다.

```sh
curl -fLO https://github.com/ssrihappy/MMS/releases/download/v0.2.7/mms-mail-secretary-0.2.7.tgz
npm install --global --prefix "$HOME/.local" --offline --ignore-scripts --no-audit --no-fund ./mms-mail-secretary-0.2.7.tgz
export PATH="$HOME/.local/bin:$PATH"
mms --version
mms start
```

CLI로 다른 포트를 쓰려면 `mms start --port 4320`을 실행하고 SSH 명령의 두 포트와 브라우저 주소를 모두 4320으로 맞춥니다. OAuth 콜백도 같은 포트를 사용합니다.

## npm으로 설치한 MMS를 systemd로 계속 실행하기

함께 제공하는 사용자 서비스는 `~/.local/bin/mms`를 실행합니다. 위의 홈 폴더 설치 방법으로 CLI를 설치한 뒤, 터미널에서 실행 중인 MMS를 종료합니다. 사용자용 systemd가 있는 환경에서 아래 명령을 **CLI를 설치한 사용자**로 실행합니다.

```sh
mkdir -p "$HOME/.config/systemd/user"
cp "$HOME/.local/lib/node_modules/mms-mail-secretary/packaging/linux/mms.service" "$HOME/.config/systemd/user/"
systemctl --user daemon-reload
systemctl --user enable --now mms.service
systemctl --user status mms.service
```

서비스는 `~/.local/bin`, `/usr/local/bin`, `/usr/bin` 또는 `/bin`에서 `node`를 찾습니다. 다른 경로에 설치했다면 `systemctl --user edit mms.service`로 서비스의 `PATH`를 설정합니다. 세션 종료 후에도 서비스를 유지하려면 컨테이너 관리자가 `loginctl enable-linger USER`를 실행합니다. 사용자용 systemd가 없는 환경에서는 `mms start`를 포그라운드로 실행할 수 있습니다.

로그는 `journalctl --user -u mms.service`로 확인합니다.

### npm 설치 제거

사용자 서비스를 등록했다면 먼저 `systemctl --user disable --now mms.service`로 종료하고 복사한 유닛을 제거합니다. 기본 전역 경로에 설치했다면 `npm uninstall -g mms-mail-secretary`를 실행합니다. 홈 폴더에 설치했다면 `npm uninstall -g --prefix "$HOME/.local" mms-mail-secretary`를 실행합니다.

## Windows PC에 설치

1. x64 Windows PC에서 `MMS-Setup-0.2.7-windows-x64.exe`를 내려받습니다.
2. 설치 파일을 실행하고 **설치**를 누릅니다.
3. 시작 메뉴의 **MMS → MMS 시작**을 선택합니다. 기본 브라우저가 열리고 오늘의 브리핑이 나타납니다.
4. 다시 접속하려면 `http://127.0.0.1:4317`을 엽니다. 서버를 멈추려면 시작 메뉴의 **MMS 종료**를 선택합니다.

Node.js는 설치 파일에 포함되어 있습니다. 기본 설치 폴더는 `%LOCALAPPDATA%\Programs\MMS`이고 메일과 메모는 `%LOCALAPPDATA%\MMS\data`에 저장합니다. Windows **설정 → 앱 → 설치된 앱**에서 MMS를 제거해도 이 데이터 폴더는 유지됩니다.

첫 실행 화면에서 왼쪽 아래에 **사용자**, 그 위에 **메일 계정 미연결**이 표시됩니다. 상단의 **수신 계정 설정**을 누르면 메일 설정으로 이동합니다.

![빈 저장소에서 시작한 오늘의 브리핑](images/briefing.png)

## 저장 위치와 연결 확인

| 확인할 내용 | 조치 |
| --- | --- |
| 앱 비밀번호 등록 또는 초안 삭제 중 `database or disk is full`이 표시됨 | [서버 저장 공간 확인하기](#서버-저장-공간-확인하기)를 참고하세요. |
| Windows 시작 메뉴를 눌러도 브라우저가 열리지 않음 | 기본 포트가 비어 있는지 확인합니다. 데이터 폴더의 `server.stderr.log`와 `server.stdout.log`에서 시작 결과를 확인합니다. |
| 컨테이너에서 서버가 떴지만 PC에서 접속할 수 없음 | SSH 터널을 유지하고 브라우저 주소를 `127.0.0.1`로 설정합니다. 서버는 컨테이너의 루프백 주소에서 수신합니다. |
| LXC 설치 중 `127.0.0.1:4317 EADDRINUSE`가 표시됨 | 컨테이너에서 `ss -ltnp 'sport = :4317'`으로 기존 프로세스를 확인합니다. 기존 MMS를 CLI로 실행 중이면 그 터미널에서 종료한 뒤 설치 명령을 다시 실행합니다. |
| PC의 SSH 명령에서 `Address already in use`가 표시됨 | PC에서 4317 포트를 사용 중인 기존 터널 또는 앱을 확인합니다. 이미 같은 컨테이너로 터널을 열었다면 기존 터널로 접속합니다. |
| Linux 재시작 후 메일 수신이 멈춤 | **설정 및 연결 → 메일 계정 → 재인증**에서 앱 비밀번호를 다시 입력합니다. POP3와 IMAP의 인증 결과를 각각 확인합니다. 0.1.1부터 사용한 계정은 업데이트 후 처음 한 번 입력합니다. |
| Mailplug 임시보관함 저장에 실패함 | **설정 및 연결 → 메일 계정**에서 발신 계정의 IMAP 인증 결과를 확인합니다. 앱 비밀번호를 바꿨다면 **재인증**을 누릅니다. [Mailplug 연결 및 사용법](USAGE.md#mailplug-수신과-보낸메일함-동기화) |
| 저장 데이터를 백업하고 싶음 | 서버를 종료하고 데이터 폴더 전체를 비공개 위치에 복사합니다. Windows 계정 암호화 키는 해당 Windows 사용자에 묶입니다. |

### 서버 저장 공간 확인하기

MMS는 메일 계정을 인증한 뒤 앱 비밀번호를 암호화해 `accounts.sqlite`에 저장합니다. 초안을 삭제할 때도 `workspace.sqlite` 옆에 복구용 파일을 잠시 씁니다. 두 작업에서 용량 오류가 발생하면 MMS 서버의 데이터 폴더부터 확인하세요. 이 오류만으로 앱 비밀번호를 재발급할 필요는 없습니다.

0.2.7 이상에서는 **설정 및 연결 → 서버 저장 공간**에서 사용량을 확인합니다. [기존 메일 최적화 방법](USAGE.md#서버-저장-공간과-메일-최적화)

LXC 설치본에서는 컨테이너 안에서 다음 명령으로 확인합니다. 다른 위치에 설치했다면 실제 데이터 경로와 서비스 계정을 사용하세요.

```sh
runuser -u mms-lxc -- df -h /var/lib/mms /tmp
df -i /var/lib/mms /tmp
du -sh /var/lib/mms/*.sqlite /var/lib/mms/updates /opt/mms-lxc
```

`Avail`은 일반 계정이 쓸 수 있는 공간이고 `IFree`는 새 파일을 만들 때 쓸 수 있는 inode 수입니다. 호스트 저장소에 여유가 있어도 컨테이너의 디스크 한도나 사용자 할당량에 도달할 수 있습니다. 데이터 폴더가 있는 볼륨의 여유 공간을 확보한 뒤 실패했던 작업을 다시 시도하세요. SQLite 파일과 저널, `accounts.key`는 그대로 두세요.

메일 수집을 시작할 때 여유 공간이 32 MiB 미만이거나 원문과 본문을 저장한 뒤 이 기준보다 적게 남을 것으로 예상되면 해당 수집을 보류합니다. 다음 동기화에서 여유 공간을 다시 확인합니다. 이 기준에 해당하는 디스크 공간을 미리 할당하지는 않습니다.

### 업데이트 파일을 받을 공간도 부족한 경우

기본 LXC 설치본에서는 이전 업데이트 폴더를 먼저 점검할 수 있습니다. 업데이트가 진행 중이면 끝날 때까지 기다립니다. 컨테이너 콘솔에서 다음 명령을 실행합니다. 점검 프로그램은 임시 경로에 저장하고 서비스 계정으로 실행합니다.

```sh
node=$(find /opt/mms-lxc -type f -path '*/bin/node' -print -quit)
tool=/run/mms-update-cache-0.2.7.mjs
curl -fsSL https://raw.githubusercontent.com/ssrihappy/MMS/v0.2.7/server/update-cache.js -o "$tool" &&
echo "f78ee5ebae704390c0074c8f3dd537a9e6973ead62b0ea93f0252a37c8fab380  $tool" | sha256sum -c - &&
chmod 0644 "$tool" &&
runuser -u mms-lxc -- "$node" "$tool" /var/lib/mms/updates
```

`current`는 활성 업데이트, `eligible`은 정리 후보, `skipped`는 확인할 수 없어 보존한 버전입니다. 후보를 확인한 뒤 같은 콘솔에서 아래 명령을 실행하면 정리된 버전이 `removed`에 표시됩니다. 메일과 계정 DB는 열지 않습니다.

```sh
runuser -u mms-lxc -- "$node" "$tool" /var/lib/mms/updates --apply
runuser -u mms-lxc -- df -h /var/lib/mms
```

후보가 없거나 공간이 여전히 부족하면 컨테이너의 다른 파일 사용량과 저장소 한도를 점검하세요. 0.2.6에서 0.2.7로 업데이트할 때는 압축 파일과 설치 파일, SQLite 작업 공간을 고려해 80 MiB 이상 여유를 두는 것을 권장합니다. 여유 공간을 확보한 뒤 설정에서 업데이트를 다시 시도합니다.

[화면으로 보는 사용법](USAGE.md)

