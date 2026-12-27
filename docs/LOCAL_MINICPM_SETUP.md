# Локальный MiniCPM-o 4.5 для LIA

Этот вариант запускает модель на твоём компьютере, а не внутри BasicDeploy.

## Важное по совместимости и железу

MiniCPM-o 4.5 — мультимодальная модель на 9B параметров. Официальная документация OpenBMB указывает:
- GGUF Q4 — около 10 GB файлов модели (отдельно нужен vision projector).
- Для edge-демо в half-duplex режиме ориентир: NVIDIA GPU от 12 GB VRAM либо Apple M3/M4/M5 с 16 GB unified memory.
- Для полноценного full-duplex на Apple указан M4 Max с 24 GB+, либо NVIDIA GPU от 12 GB.
- Обычный CPU GGUF запуск возможен через llama.cpp, но это не означает realtime audio/video.

Твоя ранее указанная Quadro 1000M с 2 GB VRAM не соответствует официальному GPU-профилю. Скрипт ниже выберет CPU режим и по умолчанию остановится, если памяти или диска недостаточно. Флаг `--force` позволяет экспериментировать, но не превращает слабое железо в realtime-систему.

Источники:
- [Официальное руководство MiniCPM-o 4.5](https://github.com/OpenBMB/MiniCPM-o/blob/main/docs/minicpm_o4dot5_en.md)
- [Официальная инструкция llama.cpp GGUF](https://github.com/OpenSQZ/MiniCPM-V-CookBook/blob/main/deployment/llama.cpp/minicpm-o4_5_llamacpp.md)
- [Официальные веса GGUF](https://huggingface.co/openbmb/MiniCPM-o-4_5-gguf)

## Установка на Kali / Debian / Ubuntu

Сначала установи системные зависимости:

```bash
sudo apt update
sudo apt install -y git cmake build-essential python3 python3-venv
```

Скопируй репозиторий LIA на компьютер и выполни проверку оборудования:

```bash
bash scripts/install-minicpm-o.sh --check-only
```

Если ресурсов достаточно:

```bash
bash scripts/install-minicpm-o.sh
```

Скрипт:
1. Клонирует или обновляет официальный llama.cpp.
2. Собирает `llama-server` для CPU.
3. Создаёт отдельное Python virtualenv, не ломая системный Python Kali.
4. Загружает официальные GGUF Q4_K_M и vision F16 файлы.
5. Не скачивает повторно уже имеющиеся файлы.
6. Выводит команду запуска сервера.

Если хочешь сознательно попробовать неподдерживаемый режим на слабом ПК:

```bash
bash scripts/install-minicpm-o.sh --force
```

Это может закончиться нехваткой RAM, очень медленной генерацией или падением процесса.

## Запуск локального endpoint

После установки запусти команду, которую напечатает скрипт. Типовой вариант:

```bash
~/.local/share/lia-minicpm/llama.cpp/build/bin/llama-server \
  --model ~/.local/share/lia-minicpm/models/minicpm-o-4.5-gguf/MiniCPM-o-4_5-Q4_K_M.gguf \
  --mmproj ~/.local/share/lia-minicpm/models/minicpm-o-4.5-gguf/MiniCPM-o-4_5-vision-F16.gguf \
  --host 127.0.0.1 --port 8081 --ctx-size 4096 --alias MiniCPM-o-4_5
```

Проверка:

```bash
curl http://127.0.0.1:8081/health
```

## Подключение LIA

Если LIA запущена на том же компьютере, добавь в её серверный `.env`:

```env
MINICPM_BASE_URL=http://127.0.0.1:8081/v1
MINICPM_MODEL=MiniCPM-o-4_5
LIA_LOCAL_MODEL_FIRST=true
```

Перезапусти LIA backend. Запросы текста и изображений будут направляться в локальный OpenAI-compatible endpoint раньше облачных HTTP-провайдеров.

### Если LIA открыта с BasicDeploy

`127.0.0.1` на BasicDeploy — это сам контейнер, а не твой компьютер. Облачный backend не может напрямую подключиться к локальному адресу ПК. Для такой схемы нужен частный аутентифицированный туннель/VPN до компьютера либо локальный запуск всего backend LIA на ПК. Не публикуй порт 8081 без авторизации в открытый Интернет.

### Что будет работать

- Локальные текстовые запросы через llama.cpp.
- Анализ изображений, если сборка llama.cpp и модель корректно поддерживают vision.
- Независимая от облака локальная обработка на этом компьютере.

### Что не следует считать готовым

- Этот llama-server endpoint не является нативным MiniCPM-o full-duplex streaming endpoint.
- Непрерывное одновременное прослушивание микрофона, просмотр видео и генерация речи требуют отдельного официального llama.cpp-omni/WebRTC runtime с соответствующим оборудованием.
- На Quadro 1000M не ожидай низкой задержки от 9B модели.


## Автоматический запуск, публичный адрес и автоопределение системы

Для режима, который нужен облачной версии LIA, используй локальный агент. Он при первом запуске установит/скачает модель, а при последующих запусках использует кэш.

### 1. Настрой локальный .env

В корне клона LIA на компьютере должен быть `.env` с тем же секретом доступа, который настроен в BasicDeploy:

```env
LIA_ACCESS_TOKEN=тот_же_секрет_что_в_защищённой_сессии_LIA
LIA_PUBLIC_URL=https://tdcx5ow4.basicdeploy.com
```

Не публикуй этот файл и не отправляй секрет в чаты.

### 2. Установи зависимости и зарегистрируй службу

```bash
sudo apt update
sudo apt install -y git cmake build-essential python3 python3-venv curl openssl
bash scripts/lia-minicpm-agent.sh --install-service
```

Для автоматического запуска после перезагрузки даже без входа в графическую сессию:

```bash
sudo loginctl enable-linger "$USER"
```

Служба запускает `scripts/lia-minicpm-agent.sh`. При первом старте агент:
- проверяет наличие llama.cpp и файлов модели;
- при необходимости собирает runtime и загружает модель с Hugging Face;
- автоматически определяет ОС, число CPU-потоков, RAM, свободный диск, GPU и VRAM;
- выбирает размер контекста, число потоков и GPU offload;
- генерирует отдельный 256-битный API-ключ и хранит его в файле с правами 600;
- запускает inference на `127.0.0.1:8081`, защищённый этим ключом;
- устанавливает официальный Cloudflare cloudflared, если его нет;
- поднимает временный HTTPS Quick Tunnel и регистрирует URL в облачной LIA через защищённую сессию.

В интерфейсе настроек LIA показываются endpoint и обнаруженные характеристики системы. Секрет inference API в браузер не передаётся.

### 3. Управление службой

```bash
systemctl --user status lia-minicpm.service
journalctl --user -u lia-minicpm.service -f
systemctl --user restart lia-minicpm.service
systemctl --user stop lia-minicpm.service
```

Логи агента: `~/.local/share/lia-minicpm/logs/agent.log`.

### Важные ограничения публичного адреса

Используется Cloudflare Quick Tunnel без домена и аккаунта. Он создаёт случайный HTTPS hostname, который меняется при новом запуске. Cloudflare прямо указывает, что Quick Tunnels предназначены для разработки, не имеют SLA, и любой обладатель URL может обратиться к origin. Поэтому llama-server дополнительно защищён случайным API-ключом, а локальный порт не публикуется напрямую. Адрес автоматически регистрируется в LIA; при рестарте облачного backend регистрацию нужно повторить, агент делает это при каждом запуске.

Для постоянного адреса потребуется собственный домен в Cloudflare и именованный Tunnel. Quick Tunnel не является постоянным production endpoint.

Ссылки:
- [Cloudflare Quick Tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)
- [Cloudflare Tunnel setup](https://developers.cloudflare.com/tunnel/get-started/)
- [MiniCPM-o 4.5 official deployment guide](https://openbmb.cn/docs/en/models/minicpm-o/minicpm-o-4.5/deploy)

**Важно:** локальный llama.cpp endpoint предоставляет HTTP текст/изображения, а не нативный full-duplex голосо-видео runtime MiniCPM-o. На Quadro 1000M с 2 ГБ VRAM будет выбран CPU-путь; производительность зависит от RAM и CPU.