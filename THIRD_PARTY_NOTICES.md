# Third-party notices

PokePings Launcher's own code is under the [MIT License](LICENSE). It includes work by other people under their own licences, listed here.

## Not covered by the MIT License

The PokePings name, logo and banner are not covered by the MIT License. This includes the logo and artwork files in `build/` and `src/renderer/shared/img/`, and `docs/banner.jpg`. All rights in them are reserved. If you publish your own version of this app, use a different name, logo and artwork.

Pokémon and other product, company and shop names belong to their owners. PokePings Launcher is unofficial. It is not affiliated with or endorsed by Nintendo, The Pokémon Company or any retailer.

## Electron and Chromium

The app is built on [Electron](https://www.electronjs.org/), which includes [Chromium](https://www.chromium.org/Home/), [Node.js](https://nodejs.org/) and FFmpeg.

The full licences are in two files next to `PokePings Launcher.exe` in every copy of the app, beside a copy of this file (`THIRD_PARTY_NOTICES.txt`) and of the MIT License (`LICENSE.txt`):

- `LICENSE.electron.txt`: Electron's licence, also copied below.
- `LICENSES.chromium.html`: licences for Chromium and the projects it includes. FFmpeg (`ffmpeg.dll`) is listed there.

If you build from source, the originals are `LICENSE` and `LICENSES.chromium.html` in `node_modules/electron/dist`.

The installer and the portable file are made with [electron-builder](https://www.electron.build/) and [NSIS](https://nsis.sourceforge.io/), which is under the zlib/libpng licence.

Source code: [Electron](https://github.com/electron/electron), [Chromium](https://source.chromium.org/chromium).

### Electron licence

```text
Copyright (c) Electron contributors
Copyright (c) 2013-2020 GitHub Inc.

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

## Fonts

The files in `src/renderer/shared/fonts` are under the SIL Open Font License, Version 1.1. They are not under the MIT License.

| File | Font | Official source |
| --- | --- | --- |
| `plus-jakarta-sans.woff2` | Plus Jakarta Sans | https://github.com/tokotype/PlusJakartaSans |
| `jetbrains-mono.woff2` | JetBrains Mono | https://github.com/JetBrains/JetBrainsMono |
| `outfit-wordmark.woff2` | Outfit | https://github.com/Outfitio/Outfit-Fonts |

These files are modified versions: they are subsets, with unused characters removed, in WOFF2 format. `outfit-wordmark.woff2` only has the letters needed for the word "PokePings".

The Open Font License does not let a modified font keep a Reserved Font Name. None of these three fonts declares one in its licence, so the subsets may keep their original names. If you replace a font, check its licence for a Reserved Font Name first. Changed versions of these fonts must stay under the Open Font License, and the fonts may not be sold on their own.

### SIL Open Font License

```text
Copyright 2020 The Plus Jakarta Sans Project Authors (https://github.com/tokotype/PlusJakartaSans)
Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono)
Copyright 2021 The Outfit Project Authors (https://github.com/Outfitio/Outfit-Fonts)

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
https://scripts.sil.org/OFL


-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded, 
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
```
