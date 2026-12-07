# Zvezek — študentski organizator (v2)

Spletna aplikacija (PWA) za organizacijo študijskih materialov po predmetih.

## Novo v v2

- **Plasti neposredno na straneh PDF-ja** — tekst, risbe (S Pen) in slike kot plasti čez posamezne strani PDF-ja. Nič več posebnih zapiskov ob PDF-u: tipkaš na računalniku, rišeš na tablici, vedno v istem dokumentu.
- **Sinhronizacija prek Google Drive** — prijava z Google računom, podatki v skriti mapi podatkov aplikacije (`appDataFolder`) v tvojem Drive (15 GB brezplačno, brez stroškov). Sinhronizirajo se predmeti, zapiski, plasti po straneh (združevanje po plasteh — tipkano na PC in narisano na tablici se sešteje) in sami PDF-ji.

## Nastavitev Google prijave (enkrat, ~5 minut, brezplačno)

1. Odpri [console.cloud.google.com](https://console.cloud.google.com/) in izberi svoj projekt.
2. **API-ji in storitve → Knjižnica** → poišči in omogoči **Google Drive API**.
3. **API-ji in storitve → Poverilnice → Ustvari poverilnice → ID odjemalca OAuth**.
   - Vrsta aplikacije: **Spletna aplikacija**
   - Pooblaščeni izvori JavaScript:
     - `https://TVOJ-GITHUB-UPORABNIK.github.io` (npr. `https://nimus2006von-commits.github.io`)
     - `http://localhost:8080` (za lokalno testiranje)
4. Skopiraj **ID odjemalca** (oblika `123…apps.googleusercontent.com`) in ga vpiši v aplikaciji: **☁ Nastavitve → Google OAuth Client ID → Shrani**.
5. Klikni **☁ Prijava in sinhronizacija**. Ob prvem prijavi Google pokaže opozorilo »Aplikacija ni preverjena« — to je pričakovano (lastna aplikacija), nadaljuj z *Napredno → Pojdi na Zvezek (nevarno)*.

Podatki so v Drive vidni samo tej aplikaciji (appDataFolder), ne v običajnem seznamu datotek. Sinhronizacija se sproži samodejno po spremembah in ob odprtju aplikacije; ročno prek **☁ Nastavitve → Prijava in sinhronizacija**.

- **Knjižnica dokumentov** — PDF, DOCX in slike, razvrščeni po predmetih (samo branje; izvirniki ostanejo nespremenjeni).
- **Zapiski s plastmi** — vsaka stran zapiska ima plasti kot v Photoshopu:
  - ✎ **risarska plast** — risanje z miško, prstom ali **S Pen** (občutljivo na pritisk),
  - **T tekstovna plast** — tipkano besedilo, premaknljivo po strani,
  - 🖼 **slikovna plast** — fotografije (npr. table, zvezek), premaknljive in povečljive.
- Vsako plast lahko **pokažeš/skriješ**, preurediš (z-order), preimenuješ ali izbrišeš.
- **Pogledi**: »Vse plasti« (združeno) ali »Samo aktivna plast« — npr. samo risba, samo tekst, samo slike.
- **Več strani** na zapisek, nazaj/naprej, dodajanje in brisanje strani.
- **Iskanje** po naslovih in vsebini zapiskov ter imenih dokumentov.
- **Izvoz**: stran kot PNG, cel zapisek kot PDF (prek Natisni → Shrani kot PDF).
- **Varnostna kopija**: izvoz in uvoz vseh podatkov (predmeti, zapiski, dokumenti) v eno JSON datoteko.
- **Deluje offline** (service worker), namestljiva kot aplikacija (Android/iOS/na računalniku).

## Zagon lokalno

Aplikacija je čista statična stran — potrebuje samo statični strežnik (ne odpri index.html kot datoteko, ker ES moduli in service worker tega ne podpirajo):

```bash
cd student-app
python3 -m http.server 8080
# nato odpri http://localhost:8080
```

## Namestitev (objava)

Najenostavneje: **GitHub Pages**.

1. Potisni to mapo v repozitorij.
2. Settings → Pages → Source: branch `main`, mapa `/ (root)`.
3. Aplikacija bo na `https://<uporabnik>.github.io/<repo>/`.

Za namestitev na telefon: odpri URL v Chromeu → meni → »Dodaj na začetni zaslon«. Na računalniku: ikona za namestitev v naslovni vrstici.

## Uporaba

- **Predmeti** v levega menija; dodajanje z `+`, preimenovanje z dvoklikom, brisanje z desnim klikom (dolg prst na telefonu).
- **Risanje**: izberi risarsko plast (ali ustvari novo) in riši. Barve in debelina so v orodjarni desno.
- **S Pen / izključitev dlani**: vklopi »Samo S Pen« — potem prsti in dlan ne rišejo, dela le peresce (deluje na Samsung Galaxy Tab / S seriji).
- **Radirka** briše cele poteze na aktivni risarski plasti; `⟲` razveljavi, `⟳` ponovi.
- **Premikanje** (`✥`): vleci tekstovne in slikovne plasti po strani.
- **Nove slike**: gumb `+ Slika` odpre izbiro datoteke ali kamere.
- **Zapisek k dokumentu**: odpri dokument → »✏️ Nov zapisek« — zapisek se poveže z dokumentom (povezava je vidna v glavi).

## Omejitve (zavestne za prvo različico)

- DOCX se prikaže prek pretvorbe (mammoth) — zapletene oblike (besedilna okna, glave/noge) se lahko izgubijo. `.doc` (star format) ni podprt — shrani kot `.docx` ali PDF.
- PDF-i so samo za branje; poudarki/risbe na PDF-ih niso podprti (namesto tega ustvari povezani zapisek).
- Podatki so shranjeni **lokalno v brskalniku** (IndexedDB) vsake naprave posebej — med napravami jih preneseš z izvozom/uvozom varnostne kopije ali z oblačno mapo.
- Brisanje podatkov brskalnika (»Počisti podatke spletnih mest«) izbriše tudi zapiske — redno izvozi kopijo.

## Struktura

```
index.html            ogrodje
styles.css            slog (vključno s tiskanjem)
js/db.js              IndexedDB + model (predmeti, dokumenti, zapiski, plasti, annotations)
js/drawing.js         risarska plast (S Pen, pritisk, radirka, undo/redo)
js/pdfdoc.js          PDF urejevalnik s plastmi na straneh (leno risanje strani)
js/app.js             UI logika (knjižnica, urejevalnik zapiskov, nastavitve, kopije)
js/drive.js           Google OAuth + Drive appDataFolder operacije
js/sync.js            sinhronizacijski mehanizem (merge po plasteh, grobnice)
js/viewers.js         bralnika DOCX (mammoth) in slik
vendor/               pdf.js 6.5.438, mammoth 1.13.1
sw.js                 service worker (offline)
gen_icons.py          generator ikon
```

## Ideje za nadaljevanje

- Izvoz strani PDF s plastmi v nov PDF
- Ročno pisanje s prepoznavo (OCR/HWR) v tekstovno plast
- Orodja za miselne vzorce (okvirji, puščice)
- Oblačni race v brisanju (trenutno: brisanje zahteva prijavo za razširjanje na druge naprave)
