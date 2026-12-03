# MMS 설치하기

Windows에서는 설치 파일을 실행합니다. Linux와 LXC에서는 일반 사용자 계정으로 CLI를 설치합니다. 두 방식 모두 같은 브라우저 화면을 사용합니다. [릴리스 다운로드](https://github.com/ssrihappy/MMS/releases)

## Windows PC에 설치

1. x64 Windows PC에서 `MMS-Setup-0.1.0-windows-x64.exe`를 내려받습니다.
2. 설치 파일을 실행합니다. 아래 화면에서 **설치**를 누르고 설치를 마칩니다.
3. 시작 메뉴의 **MMS → MMS 시작**을 선택합니다. 기본 브라우저가 열리고 오늘의 브리핑이 나타납니다.
4. 다시 접속하려면 `http://127.0.0.1:4317`을 엽니다. 서버를 멈추려면 시작 메뉴의 **MMS 종료**를 선택합니다.

![Windows에서 실행한 MMS 설치 마법사의 첫 화면](images/installer.png)

Node.js는 설치 파일에 포함되어 있습니다. 기본 설치 폴더는 `%LOCALAPPDATA%\Programs\MMS`이고 메일과 메모는 `%LOCALAPPDATA%\MMS\data`에 저장합니다. Windows **설정 → 앱 → 설치된 앱**에서 MMS를 제거해도 이 데이터 폴더는 유지됩니다.

첫 실행 화면에서 왼쪽 아래에 **사용자**, 그 위에 **메일 계정 미연결**이 표시됩니다. 상단의 **수신 계정 설정**을 누르면 메일 설정으로 이동합니다.

![빈 저장소에서 시작한 오늘의 브리핑](images/briefing.png)

## Linux 또는 LXC에 CLI 설치

컨테이너에 로그인해 `node --version`과 `npm --version`을 실행합니다. Node.js 24.2 이상과 npm이 필요합니다. 설치 파일에 화면과 앱 의존성이 들어 있습니다. [Node.js 다운로드](https://nodejs.org/en/download)

```sh
curl -fLO https://github.com/ssrihappy/MMS/releases/download/v0.1.0/mms-mail-secretary-0.1.0.tgz
npm install --global --prefix "$HOME/.local" --offline --ignore-scripts --no-audit --no-fund ./mms-mail-secretary-0.1.0.tgz
export PATH="$HOME/.local/bin:$PATH"
mms --version
mms start
```

`mms --version`이 `0.1.0`을 출력하고 `mms start`가 접속 주소를 출력합니다. 같은 PC에서는 해당 주소를 엽니다. 다른 PC에서 LXC에 접속할 때는 그 PC의 새 터미널에서 아래 명령을 실행합니다. `USER`와 `LXC_HOST`를 컨테이너의 SSH 계정과 주소로 바꿉니다.

```sh
ssh -N -L 127.0.0.1:4317:127.0.0.1:4317 USER@LXC_HOST
```

터널을 열어 둔 채 PC 브라우저에서 `http://127.0.0.1:4317`에 접속합니다. PC의 4317 포트를 이미 사용 중이라면 컨테이너에서도 `mms start --port 4320`을 실행하고 SSH 명령과 브라우저 주소의 포트를 모두 4320으로 맞춥니다. OAuth 콜백도 같은 포트를 사용합니다.

기본 데이터 폴더는 `$XDG_DATA_HOME/mms`입니다. 해당 변수가 없으면 `~/.local/share/mms`를 사용합니다. 다른 경로를 쓰려면 `mms start --data-dir /경로/mms`를 실행합니다. 서버와 SSH 터널은 각 터미널에서 `Ctrl+C`로 종료합니다. 새 터미널에서도 `mms`를 사용하려면 셸 설정 파일에 위의 `export PATH`를 추가합니다.

### systemd가 있는 컨테이너에서 계속 실행

사용자용 systemd가 실행되는 컨테이너에서는 먼저 터미널에서 실행한 MMS를 종료합니다. 아래 명령을 **CLI를 설치한 사용자**로 실행합니다.

```sh
mkdir -p "$HOME/.config/systemd/user"
cp "$HOME/.local/lib/node_modules/mms-mail-secretary/packaging/linux/mms.service" "$HOME/.config/systemd/user/"
systemctl --user daemon-reload
systemctl --user enable --now mms.service
systemctl --user status mms.service
```

서비스는 `~/.local/bin`, `/usr/local/bin`, `/usr/bin` 또는 `/bin`에서 `node`를 찾습니다. 다른 경로에 설치했다면 `systemctl --user edit mms.service`로 서비스의 `PATH`를 설정합니다. 세션 종료 후에도 서비스를 유지하려면 컨테이너 관리자가 `loginctl enable-linger USER`를 실행합니다. 사용자용 systemd가 없는 환경에서는 `mms start`를 포그라운드로 실행할 수 있습니다.

로그는 `journalctl --user -u mms.service`로 확인합니다. 설치를 해제하려면 서비스를 사용한 경우 먼저 `systemctl --user disable --now mms.service`로 종료하고 복사한 유닛을 제거합니다. 이어서 `npm uninstall --global --prefix "$HOME/.local" mms-mail-secretary`를 실행합니다.

## 저장 위치와 연결 확인

| 확인할 내용 | 조치 |
| --- | --- |
| Windows 시작 메뉴를 눌러도 브라우저가 열리지 않음 | 기본 포트가 비어 있는지 확인합니다. 데이터 폴더의 `server.stderr.log`와 `server.stdout.log`에서 시작 결과를 확인합니다. |
| 컨테이너에서 서버가 떴지만 PC에서 접속할 수 없음 | SSH 터널을 유지하고 브라우저 주소를 `127.0.0.1`로 설정합니다. 서버는 컨테이너의 루프백 주소에서 수신합니다. |
| Linux 재시작 후 메일 수신이 멈춤 | **설정 및 연결 → 메일 계정 → 재인증**에서 앱 비밀번호를 다시 입력합니다. Linux 서버는 앱 비밀번호와 OAuth 토큰을 메모리에 보관합니다. |
| Mailplug 웹메일 로그인 창이 필요함 | Mailplug의 브라우저 연동에는 서버 쪽 Google Chrome과 로그인할 그래픽 세션이 필요합니다. 화면 없는 LXC에서는 POP3 수신과 IMAP·SMTP 기반 기능을 사용합니다. |
| 저장 데이터를 백업하고 싶음 | 서버를 종료하고 데이터 폴더 전체를 비공개 위치에 복사합니다. Windows 계정 암호화 키는 해당 Windows 사용자에 묶입니다. |

[화면으로 보는 사용법](USAGE.md)

