# Wwise player

Play the sounds that games store with [Audiokinetic Wwise](https://www.audiokinetic.com/), right in the browser. Open a sound (`.wem`), a SoundBank (`.bnk`) or a file package (`.pck`), listen to it, and download it as Ogg or WAV.

**[Open the player](https://mumtazaziz.github.io/wwise-player/)**. Your files stay on your computer: nothing is uploaded.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png">
  <img src="docs/screenshot-light.png" alt="The player with a package open. A list of banks and sounds is on the left. On the right, an Opus sound is loaded, with its buffer, download buttons and format details.">
</picture>

## Features

- **Browse packages and banks**, including banks inside packages. Only the index and the rows you see are read, so large packages open quickly.
- **Find sounds** by ID or language. Wwise stores hashes instead of names, but if you know a full name, typing it finds its ID.
- **No re-encoding** of Vorbis and Opus. The packets are remuxed to WebM while the sound plays, and to Ogg when you download it.
- **See what was rebuilt** to make a sound playable, such as the Vorbis headers and codebooks that Wwise leaves out.

## Supported codecs

| Codec                      | Download                    |
| -------------------------- | --------------------------- |
| Wwise Vorbis               | Ogg                         |
| Wwise Opus                 | Ogg                         |
| Ogg Opus (Wwise 2018–2019) | Ogg, as stored in the WEM   |
| PCM, 16-bit and 24-bit     | WAV, with the samples as is |
| PCM, 32-bit float          | WAV, with the samples as is |
| PTADPCM                    | WAV, decoded to 16-bit PCM  |
| IMA ADPCM                  | WAV, as Xbox IMA ADPCM      |

Only PTADPCM is decoded for a download, because there is no WAV format for it that players know. Nothing is lost, but the file is about 3.5 times as large as the WEM. Few players know the IMA ADPCM of the Xbox, but FFmpeg does, with one or two channels.

24-bit PCM, 32-bit float, IMA ADPCM and Ogg Opus have only been tested with generated files. If one from a game doesn't work, please open an issue.

### Limits

- Big-endian files, from older consoles, are not supported.
- Console codecs such as XMA2 and ATRAC9 are not supported, and neither is the Opus of the Nintendo Switch.
- Vorbis with 12 channels can be downloaded, but Chromium can't play it.
- The player has been tested in Chromium. Firefox and Safari are untested.

## How it works

Browsers can stream audio in pieces through [Media Source Extensions](https://developer.mozilla.org/en-US/docs/Web/API/Media_Source_Extensions_API), but they don't know Wwise's formats. The player finds the packets in a WEM, puts back what Wwise left out, and writes about a second of WebM at a time, shortly before it is needed. ADPCM is decoded a second at a time in the same way, and goes into MP4 as uncompressed FLAC, because browsers can't stream plain samples. PCM becomes a WAV file instead. That and the files for a download need the whole sound, so a worker makes them and the page stays responsive.

| Folder                     | Contents                                             |
| -------------------------- | ---------------------------------------------------- |
| [`src/wwise`](src/wwise)   | Reads Wwise files, and writes WebM, MP4, Ogg and WAV |
| [`src/player`](src/player) | Feeds the audio element and keeps the buffer filled  |
| [`src/export`](src/export) | Makes Ogg and WAV files in a worker                  |
| [`src/ui`](src/ui)         | The interface                                        |
| [`tests`](tests)           | Tests, which make their own small Wwise files        |

It is built with [React](https://react.dev/), [Effect](https://effect.website/) and [Tailwind CSS](https://tailwindcss.com/).

## Development

The project uses [Vite+](https://viteplus.dev/guide/), which comes with the `vp` command.

```sh
vp install    # Install the dependencies
vp dev        # Start the development server
vp check      # Check formatting, lint rules and types
vp test run   # Run the tests
vp run build  # Build the site to dist/
```

## Credits

- [ww2ogg](https://github.com/hcs64/ww2ogg) and [vgmstream](https://github.com/vgmstream/vgmstream) documented these formats long before this project. No code was copied from them.
- [aoTuV](https://ao-yumi.github.io/aotuv_web/) by Aoyumi, based on libvorbis by the Xiph.Org Foundation, is the source of the Vorbis codebooks.

## License

The code is available under the [MIT License](LICENSE).

The Vorbis codebooks in [`src/wwise/codebooks.bin`](src/wwise/codebooks.bin) come from [aoTuV](https://ao-yumi.github.io/aotuv_web/) and are under its [BSD-style license](public/aotuv-license.txt) instead. [`scripts/make-codebooks.ts`](scripts/make-codebooks.ts) makes that file from the source code of aoTuV.

This project is not affiliated with or endorsed by Audiokinetic. Wwise is a trademark of Audiokinetic Inc. The player comes with no game audio, so make sure that you are allowed to use the files you open.
