# mod-102

Claude Code 세션 대화를 읽어, 아직 끝나지 않은 일을 프로젝트별 체크리스트로 자동 정리하고 기한을 제안하는 사이드 패널 mod입니다.

## 쓰는 법
- 세션을 시작하면 패널이 열리고, 이 프로젝트의 세션들을 자동으로 분석합니다. `/102` 로 다시 열 수 있습니다.
- 항목 앞의 ○를 누르면 완료로 체크됩니다. 완료는 직접 체크한 것만 인정합니다.
- 항목을 누르면 상태 변경, 기한 조정, 제거, 출처 세션 흐름 도식이 열립니다. 제거한 유형은 이후 분석에서 제외됩니다.

## 동작 메모
- 같은 프로젝트 루트에 저장된 세션을 한 그룹으로 봅니다.
- 데이터는 로컬 플러그인 저장소에만 저장됩니다. 대화 분석에는 모델 호출이 사용됩니다.
- 상세 기획은 `PROJECT.md`를 참고하세요.

## 설치
Claude Code 세션(터미널)에서:

`/plugin install mod-102 --marketplace baggy102/mod-task-manager`

셸에서:

`claude plugin install mod-102 --marketplace baggy102/mod-task-manager`

데스크톱 앱(로컬 폴더로 시작한 Code 세션)에서는 `/plugin`이 동작하지 않으니, 입력창 옆 + → Plugins → Add marketplace에 `baggy102/mod-task-manager`를 넣고 Add plugin으로 `mod-102`를 추가하세요.

설치 후 세션에서 `/102`로 패널을 엽니다. `/102-reset`은 이 프로젝트의 태스크를 비우고 다시 분석합니다.
