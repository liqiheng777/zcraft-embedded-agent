# Chip packs

ZCraft ships with STM32F1 support built in (`app/src/packs/stm32f1`: CMSIS, device headers, startup files, HAL). Every other family is an optional **chip pack**: a `.7z` archive that ZCraft verifies by SHA-256 and unpacks into its user-data folder.

| Pack id | Contents | Built by |
|---|---|---|
| `stm32f0`, `stm32f4`, `stm32g0` | CMSIS device headers, GCC startup files, HAL / LL drivers (official STMicroelectronics repositories, unmodified) | `scripts/build-packs.js` |
| `gd32` | GD32 SPL, CMSIS headers, startup files (`CommunityGD32Cores/gd32-pio-spl-package`) | `scripts/build-packs.js` |
| `c51` | SDCC compiler, stcgal flasher and the Python runtime it needs | `scripts/build-packs-tools.py` |
| `arduino-avr` | arduino-cli, Arduino AVR core 1.8.6, AVR GCC, avrdude | `scripts/build-packs-tools.py` |
| `esp32` | arduino-cli, ESP32 Arduino core 3.0.7, Xtensa / RISC-V compilers, esptool | `scripts/build-packs-tools.py` |
| `examples` | Basic HAL / LL examples from the STM32Cube firmware packages (BSD-3-Clause) | `scripts/build-examples.py` |

ZCraft does **not** host these archives. Each one bundles third-party software under its own license, so you build them yourself from the official sources, or use packs that someone in your organization built.

## Building

```bash
# STM32F0/F4/G0 + GD32 (sources: git clones of the official repositories)
git clone --depth 1 https://github.com/STMicroelectronics/cmsis_device_f4 src/cmsis_device_f4
git clone --depth 1 https://github.com/STMicroelectronics/stm32f4xx_hal_driver src/stm32f4xx_hal_driver
#   … same for f0 / g0, and CommunityGD32Cores/gd32-pio-spl-package as src/gd32spl
node scripts/build-packs.js src dist-packs stm32f4        # or omit the id to build all

# Platform packs (Windows targets); download inputs as listed in scripts/fetch-test-tools.sh
python3 scripts/build-packs-tools.py <downloads> <sources> dist-packs win c51 arduino-avr

# Example library (sparse checkouts of STM32CubeF0/F1/F4/G0 as cF0 cF1 cF4 cG0)
python3 scripts/build-examples.py <workdir> dist-packs/zcraft-pack-examples-1.15.0.7z
```

Every script writes the archive plus an entry in **`packs.json`** in the output folder:

```json
{
  "stm32f4": { "file": "zcraft-pack-stm32f4-1.11.0.7z", "version": "1.11.0", "size": 978183, "sha256": "…" }
}
```

## Using

Go to **Settings → Development environment → Chip support pack source** and enter either:

- a **local folder** such as `D:\zcraft-packs`, which contains the `.7z` files and `packs.json`, or
- an **HTTP(S) base URL** where the same files are served, such as a GitHub release, an intranet server or object storage.

When ZCraft installs a pack, it does the following:

1. It reads `packs.json` from the source. If an entry exists for the pack, ZCraft uses that file name, version and SHA-256. Otherwise it falls back to the default file name and the reference checksum compiled into `chippacks.js`.
2. It downloads the archive (or reads it from the folder) and verifies the SHA-256. On a mismatch it refuses to install.
3. It unpacks the archive into `userData/packs/<id>/<version>`. A file in a local folder is never deleted.

The agent can also request a pack by itself (`chip_pack_install`) when a build reports `need_pack`. As with every installation, this needs your approval on a permission card.
