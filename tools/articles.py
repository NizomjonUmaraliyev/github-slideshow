# Builds the noutgo Telegraph articles as Telegraph Node JSON (one file per page).
# Facts come only from the manufacturer / chipmaker pages listed under "Manbalar" in each article.
import json, sys

def t(tag, *children, **attrs):
    n = {"tag": tag}
    if attrs: n["attrs"] = attrs
    kids = [c for c in children if c is not None]
    if kids: n["children"] = kids
    return n

def p(*parts): return t("p", *parts)
def b(x): return t("b", x)
def i(x): return t("i", x)
def a(text, href): return t("a", text, href=href)
def h3(x): return t("h3", x)
def h4(x): return t("h4", x)
def ul(*items): return t("ul", *[t("li", *(it if isinstance(it, tuple) else (it,))) for it in items])
def img(src): return t("figure", t("img", src=src))

BOT = "https://t.me/noutgo_robot?start=catalog"
ADMIN = "https://t.me/noutgo"
CH = "https://t.me/noutgo_uz"

def footer(ad_id=None):
    out = [h3("noutgo’da")]
    if ad_id:
        out.append(p("Bizdagi nusxaning holati, batareyasi, rasmlari va narxi e’londa: ", a(f"t.me/noutgo_uz/{ad_id}", f"{CH}/{ad_id}"), "."))
    out.append(p("Hozir sotuvdagi barcha noutbuklar: ", a("katalog (bot)", BOT), " · savollar: ", a("@noutgo", ADMIN), " · 📞 +998 20 036 20 03."))
    out.append(p(i("Har bir noutbuk tekshiriladi, kamchiliklari e’londa ochiq yoziladi, 2 hafta kafolat beriladi.")))
    return out

def sources(*links):
    return [h4("Manbalar"), ul(*[(a(name, url),) for name, url in links])]

ARM_NOTE = ul(
    ("Bu ", b("Snapdragon (Arm)"), " protsessorli Windows 11 noutbuk. Microsoft’ning yozishicha, ko‘pchilik Windows dasturlari Arm kompyuterlarda ishlaydi: Arm uchun yozilganlari to‘g‘ridan-to‘g‘ri, qolganlari (x86/x64) esa Prism emulyatori orqali."),
    ("Microsoft 365 (Word, Excel, PowerPoint, Outlook, Teams) Arm uchun maxsus versiyada ishlaydi."),
    ("Faqat Arm uchun drayveri bo‘lmagan qurilma va dasturlar ishlamasligi mumkin (masalan, eski printer drayverlari yoki maxsus himoya dasturlari). Kerakli dasturingiz bo‘lsa, sotib olishdan oldin so‘rang — tekshirib beramiz."),
)
ARM_SRC = [("Microsoft — Windows Arm-based PCs FAQ", "https://support.microsoft.com/en-us/windows/experience/platform-variants/windows-arm-based-pcs-faq"),
           ("Microsoft Learn — Arm-based Surface devices FAQ (Prism)", "https://learn.microsoft.com/en-us/surface/surface-arm-faq")]

def article(key, title, photo, intro, specs, who, watch, ad_id, srcs, arm=False):
    body = []
    if photo: body.append(img(photo))
    body += [p(*intro), h3("Asosiy xususiyatlari (rasmiy ma’lumot)"), ul(*specs), h3("Kimga mos"), p(who)]
    body += [h3("Nimalarga e’tibor bering"), ul(*watch)]
    if arm: body += [h3("Snapdragon (Arm) haqida qisqacha"), ARM_NOTE]
    body += footer(ad_id)
    body += sources(*srcs, *(ARM_SRC if arm else []))
    return {"key": key, "title": title, "content": body}

PH = json.loads(sys.argv[1]) if len(sys.argv) > 1 else {}

A = []

A.append(article("guide", "B/u noutbuk tanlash: 6 ta muhim tekshiruv", None,
  ["Ishlatilgan (b/u) noutbuk yangisidan ancha arzon, lekin to‘g‘ri tanlash uchun bir nechta narsani bilish kerak. Quyida — har bir xaridor tekshirishi kerak bo‘lgan asosiy jihatlar."],
  [(b("Batareya: "), "foizi (yomkost) va sikllar soni. Windows’da ", t("code", "powercfg /batteryreport"), " buyrug‘i batareya hisobotini chiqaradi: zavoddagi sig‘im (Design capacity), hozirgi to‘liq sig‘im (Full charge capacity) va sikllar soni (Cycle count). noutgo e’lonlarida bu ma’lumot doim yoziladi."),
   (b("Zaryadlovchi quvvati (W): "), "har bir model uchun ishlab chiqaruvchi tavsiya qilgan quvvat bor. Masalan, Microsoft Surface Book 3 13.5\" (NVIDIA videokartali) uchun kamida 95W zaryadlovchi talab qiladi. Kuchsizroq zaryadlovchi sekin zaryadlaydi va og‘ir ishda batareyani ushlab tura olmaydi."),
   (b("RAM platada kavsharlanganmi: "), "ko‘p yupqa noutbuklarda RAM platada va keyin oshirib bo‘lmaydi (masalan, Lenovo Yoga Slim 7x — 16GB, almashtirilmaydi). Ba’zilarida esa slot bor: ASUS Vivobook 17X’da 8GB platada + 1 ta slot, jami 16GB gacha. Kelajakda RAM qo‘shmoqchi bo‘lsangiz, buni oldindan so‘rang."),
   (b("Ekran turi: "), "TN, IPS va OLED farq qiladi. Masalan, Lenovo IdeaPad Slim 3 uchun Lenovo ikki xil ekran ko‘rsatadi: TN (250 nit, ko‘rish burchagi tor) va IPS (300 nit, 85° ko‘rish burchagi). OLED esa chuqur qora rang va yorqin ranglar beradi."),
   (b("Snapdragon (Arm) yoki Intel/AMD: "), "Snapdragon noutbuklarda batareya uzoq ishlaydi, ko‘pchilik dasturlar ishlaydi, lekin Arm uchun drayveri yo‘q ba’zi qurilma va dasturlar ishlamasligi mumkin (Microsoft ma’lumoti). Kerakli dasturlaringiz ro‘yxatini oldindan aytsangiz, tekshirib beramiz."),
   (b("Tashqi holat va kamchiliklar: "), "ezilgan joy, chiziq, ekrandagi dog‘, klaviatura va portlar. noutgo’da har bir kamchilik e’londa rasm bilan ochiq yoziladi.")],
  "Birinchi marta b/u noutbuk olayotgan har bir xaridor uchun.",
  ["Noutbukni qo‘lga olganda zaryad, Wi-Fi, kamera, mikrofon, karnay va barcha portlarni tekshirib ko‘ring.",
   "Batareya hisobotini (powercfg /batteryreport) so‘rang yoki o‘zingiz tekshiring.",
   "Zaryadlovchi original va quvvati modelga mos ekanini aniqlang."],
  None,
  [("Microsoft Learn — Powercfg command-line options (/batteryreport)", "https://learn.microsoft.com/en-us/windows-hardware/design/device-experiences/powercfg-command-line-options"),
   ("Microsoft — Surface Book charging requirements", "https://support.microsoft.com/en-us/surface/battery/surface-charging-requirements-and-power-supplies-surface-book"),
   ("Lenovo PSREF — Yoga Slim 7 14Q8X9", "https://psref.lenovo.com/Detail/Yoga_Slim_7_14Q8X9?M=83ED0001US"),
   ("ASUS — Vivobook 17X (K1703) tech specs", "https://www.asus.com/us/laptops/for-home/vivobook/vivobook-17x-k1703-12th-gen-intel/techspec/"),
   ("Lenovo PSREF — IdeaPad Slim 3 15IAN8", "https://psref.lenovo.com/syspool/Sys/PDF/IdeaPad/IdeaPad_Slim_3_15IAN8/IdeaPad_Slim_3_15IAN8_Spec.pdf"),
   ("Microsoft — Windows Arm-based PCs FAQ", "https://support.microsoft.com/en-us/windows/experience/platform-variants/windows-arm-based-pcs-faq")]))

A.append(article("yoga7x", "Lenovo Yoga Slim 7x (Snapdragon X Elite): 3K OLED ekranli yengil noutbuk", PH.get("P1956"),
  ["Lenovo Yoga Slim 7x (14Q8X9) — 2024-yilda chiqqan, Copilot+ PC toifasidagi ", b("Snapdragon X Elite"), " protsessorli yupqa noutbuk. Asosiy ustunligi — 14.5\" 3K OLED ekran va uzoq ishlaydigan batareya."],
  ["Protsessor: Snapdragon X Elite X1E-78-100 — 12 yadro, 3.4GHz gacha; NPU (sun’iy intellekt bloki) 45 TOPS",
   "RAM: 16GB LPDDR5X-8448 — platada kavsharlangan, oshirib bo‘lmaydi",
   "SSD: 512GB M.2 2242 PCIe 4.0 NVMe — 1 ta slot, 1TB gacha almashtirish mumkin",
   "Ekran: 14.5\" 3K (2944×1840) OLED, 90Hz, sensorli, 100% DCI-P3, 500 nit (HDR’da 1000 nit gacha), Dolby Vision",
   "Portlar: 3 × USB-C (USB4 40Gbps, zaryad va monitor uchun). USB-A va kartrider yo‘q",
   "Batareya: 70Wh; Lenovo testida — veb-sahifalarda 16.4 soat, video ko‘rishda 23.8 soat gacha",
   "Zaryadlovchi: 65W USB-C",
   "Wi-Fi 7, Bluetooth 5.4, 1080p kamera + IR (yuz bilan kirish), 4 ta karnay (Dolby Atmos)",
   "Og‘irligi: 1.28 kg dan; alyuminiy korpus; rangi Cosmic Blue"],
  "Ko‘p yuradigan talaba va mutaxassislar, kino va rasmlar bilan ishlaydiganlar — ekran sifati va batareya muhim bo‘lganlar uchun.",
  ["Faqat USB-C portlar bor — fleshka (USB-A) yoki HDMI uchun adapter kerak bo‘ladi.",
   "RAM 16GB va keyin oshirilmaydi — bu hajm ofis, o‘qish va dasturlash uchun yetarli.",
   "Batareyaning hozirgi foizi va sikllari har bir nusxada har xil — e’londa ko‘rsatilgan."],
  1956,
  [("Lenovo PSREF — Yoga Slim 7 14Q8X9 (83ED0001US)", "https://psref.lenovo.com/Detail/Yoga_Slim_7_14Q8X9?M=83ED0001US"),
   ("Lenovo PSREF — Yoga Slim 7 14Q8X9 spec sheet (PDF)", "https://psref.lenovo.com/syspool/Sys/PDF/Yoga/Yoga_Slim_7_14Q8X9/Yoga_Slim_7_14Q8X9_Spec.PDF")],
  arm=True))

A.append(article("swift14ai", "Acer Swift 14 AI (Snapdragon X Elite): 120Hz ekran va 75Wh batareya", PH.get("P1946"),
  ["Acer Swift 14 AI (SF14-11) — Acer’ning birinchi Copilot+ PC noutbuki. ", b("Snapdragon X Elite"), " protsessor, 120Hz ekran va katta 75Wh batareya bilan."],
  ["Protsessor: Snapdragon X Elite X1E-78-100 — 12 yadro, 3.4GHz gacha; NPU 45 TOPS",
   "Videokarta: Qualcomm Adreno (3.8 TFLOPS gacha), RAM’dan umumiy xotira",
   "RAM: LPDDR5X (bizdagi nusxada 16GB)",
   "Ekran: 14.5\" WQXGA (2560×1600) IPS, 120Hz, 100% sRGB; sensorli versiyasi bor (SF14-11T)",
   "Portlar: 2 × USB-C (USB4), 2 × USB-A 3.2, 3.5mm audio",
   "Batareya: 75Wh; Acer testida — veb-sahifalarda 18 soat, video ko‘rishda 26 soat gacha (sensorsiz ekranli versiyada o‘lchangan)",
   "Zaryadlovchi: 65W",
   "Wi-Fi 7, Bluetooth 5.4, barmoq izi skaneri, yoritgichli klaviatura",
   "Og‘irligi: 1.36 kg; alyuminiy korpus; rangi Iron (to‘q kulrang)"],
  "Kun bo‘yi zaryadsiz ishlash kerak bo‘lganlar, ofis, o‘qish va ko‘p oynada ishlaydiganlar uchun. USB-A portlari borligi uchun adaptersiz fleshka ulanadi.",
  ["Acer ko‘rsatgan batareya vaqti sensorsiz ekranli versiyada o‘lchangan — sensorli versiyada biroz kamroq bo‘lishi mumkin.",
   "HDMI porti yo‘q — monitor USB-C orqali yoki adapter bilan ulanadi."],
  1946,
  [("Acer — Swift 14 AI e’lon qilinishi (spetsifikatsiya jadvali)", "https://news.acer.com/acer-announces-its-first-ngai-pc-the-swift-14-ai-laptop"),
   ("Acer — Swift 14 AI sahifasi (portlar, batareya)", "https://www.acer.com/us-en/laptops/swift/swift-14-ai"),
   ("Acer — SF14-11 tech specs (65W, rang)", "https://www.acer.com/us-en/laptops/swift/swift-14-ai/pdp/NX.KZXAA.003")],
  arm=True))

A.append(article("omnibook5-16", "HP OmniBook 5 16 (Snapdragon X Plus): katta OLED ekranli noutbuk", PH.get("P1845"),
  ["HP OmniBook 5 16 — 16 dyuymli OLED ekranli, ", b("Snapdragon X Plus"), " protsessorli Copilot+ PC. Katta ekran va uzoq batareya kerak bo‘lganlar uchun."],
  ["Protsessor: Snapdragon X Plus X1P-42-100 — 8 yadro, 3.4GHz gacha; NPU 45 TOPS",
   "RAM: LPDDR5x-8448, platada (bizdagi nusxada 16GB)",
   "SSD: PCIe Gen4 NVMe M.2 (bizdagi nusxada 1TB)",
   "Ekran: 16\" 2K (1920×1200) OLED, sensorli, 300 nit, 100% DCI-P3",
   "Portlar: 2 × USB-C 10Gbps (zaryad + DisplayPort 1.4a), 1 × USB-A 10Gbps, 3.5mm audio",
   "Batareya: 59Wh, 3-cell; tez zaryad — 30 daqiqada taxminan 50%",
   "Wi-Fi 6E, Bluetooth 5.3, kamera shtorkasi",
   "Og‘irligi: taxminan 1.6 kg (3.52 lb); rangi Glacier Silver, alyuminiy"],
  "Katta ekranda ishlash, kino ko‘rish, o‘qish va ofis uchun — ayniqsa ko‘zga qulay katta OLED ekran kerak bo‘lsa.",
  ["Ekran yorqinligi 300 nit — quyosh tushadigan joyda ishlash uchun eng yorqini emas.",
   "RAM platada — keyin oshirib bo‘lmaydi."],
  1845,
  [("HP — OmniBook 5 16 (16-fb0037nr) texnik xususiyatlari", "https://www.hp.com/us-en/shop/pdp/hp-omnibook-5-ngai-16-fb0037nr"),
   ("HP — OmniBook 5 seriyasi", "https://www.hp.com/us-en/shop/mdp/hp-omnibook-5-16-3074457345618044168--1")],
  arm=True))

A.append(article("surfacebook3", "Microsoft Surface Book 3 13.5\": ekrani ajraladigan, videokartali noutbuk", PH.get("P1967"),
  ["Surface Book 3 — ekrani klaviaturadan ajralib, planshetga aylanadigan noutbuk. i7 versiyasida alohida ", b("NVIDIA GeForce GTX 1650"), " videokarta bor — dizayn, montaj va yengil o‘yinlar uchun."],
  ["Protsessor: Intel Core i7-1065G7 (4 yadro, 10-avlod)",
   "Videokarta: NVIDIA GeForce GTX 1650 Max-Q, 4GB GDDR5 (i7 versiyasida)",
   "Ekran: 13.5\" PixelSense, 3000×2000 (267 PPI), 3:2, sensorli, Surface Pen bilan ishlaydi",
   "Portlar: 2 × USB-A 3.1 Gen 2, 1 × USB-C 3.1 Gen 2, to‘liq SD kartrider, 2 × Surface Connect (biri klaviaturada, biri planshetda), 3.5mm audio",
   "Kameralar: 5MP old (Windows Hello) va 8MP orqa",
   "Wi-Fi 6, Bluetooth 5.0",
   "Batareya: Microsoft testida — klaviatura bilan 15.5 soat gacha (i5 versiyada o‘lchangan)",
   "Og‘irligi: i7 — 1.642 kg (klaviatura bilan); magniy korpus, rangi Platinum",
   "Zaryadlash: Microsoft i7 13.5\" qutisiga 102W zaryadlovchi qo‘ygan; videokartali versiyaga kamida 95W kerak"],
  "Dizaynerlar, chizish (stilus bilan), foto/video montaj, dasturlash va yengil o‘yinlar uchun — bitta qurilmada noutbuk va planshet kerak bo‘lsa.",
  ["Zaryadlovchi kamida 95W bo‘lishi kerak — kuchsizrog‘i bilan og‘ir ishda batareya tushib ketishi mumkin.",
   "Microsoft ko‘rsatgan batareya vaqti i5 versiyada o‘lchangan; i7 + videokartali versiyada kamroq bo‘ladi.",
   "Ekran ajraladigan qism (ulagich) to‘g‘ri ishlashini qo‘lga olganda tekshirib ko‘ring."],
  1967,
  [("Microsoft — Surface Book 3 specs and features", "https://support.microsoft.com/en-us/surface/models/surface-book-3-specs-and-features"),
   ("Microsoft — Surface Book charging requirements", "https://support.microsoft.com/en-us/surface/battery/surface-charging-requirements-and-power-supplies-surface-book")]))

A.append(article("vivobook17x", "ASUS Vivobook 17X (i5-12500H): katta 17.3\" ekranli kuchli noutbuk", PH.get("P1962"),
  ["ASUS Vivobook 17X (K1703ZA) — katta 17.3 dyuymli ekran va 12-avlod ", b("Intel Core i5-12500H"), " protsessorli noutbuk. Ko‘p oynada ishlash va katta ekran kerak bo‘lganlar uchun."],
  ["Protsessor: Intel Core i5-12500H — 12 yadro (4P + 8E), 4.5GHz gacha, 18MB kesh",
   "Videokarta: Intel Iris Xe — faqat ikki kanalli RAM bilan ishlaydi (platadagi + slotdagi modul)",
   "RAM: 8GB DDR4 platada + 1 ta SO-DIMM slot; jami 16GB gacha",
   "SSD: 1 × M.2 2280 PCIe 3.0 x4 slot",
   "Ekran: 17.3\" Full HD (1920×1080), 60Hz, 250 nit, 45% NTSC, antiblik",
   "Portlar: 2 × USB-A 3.2, 1 × USB-C 3.2, 1 × USB-A 2.0, HDMI 1.4, 3.5mm audio",
   "Batareya: 50Wh; zaryadlovchi: 90W yoki 65W (modelga qarab)",
   "Wi-Fi 6, Bluetooth 5.1, 720p kamera (shtorkali), yoritgichli klaviatura",
   "Og‘irligi: 2.10 kg; ranglari: Quiet Blue, Transparent Silver"],
  "O‘qish, ofis, buxgalteriya, dasturlash — katta ekran va ko‘p portlar kerak bo‘lganlar uchun. Asosan stolda ishlatiladigan noutbuk.",
  ["2.1 kg — har kuni ko‘tarib yurish uchun og‘irroq.",
   "Ekran 250 nit va 45% NTSC — rang bilan aniq ishlash (dizayn) uchun emas, oddiy ish uchun yaxshi.",
   "RAM’ni 16GB gacha oshirish mumkin — bu katta afzallik."],
  1962,
  [("ASUS — Vivobook 17X (K1703, 12th Gen Intel) tech specs", "https://www.asus.com/us/laptops/for-home/vivobook/vivobook-17x-k1703-12th-gen-intel/techspec/")]))

A.append(article("ideapad3-15", "Lenovo IdeaPad Slim 3 15.6\" (i3-N305): arzon va katta ekranli noutbuk", PH.get("P1951"),
  ["Lenovo IdeaPad Slim 3 (15IAN8) — o‘qish, internet va ofis uchun ", b("Intel Core i3-N305"), " protsessorli tejamkor noutbuk."],
  ["Protsessor: Intel Core i3-N305 — 8 yadro / 8 oqim, 3.8GHz gacha, 6MB kesh",
   "Videokarta: Intel UHD Graphics",
   "RAM: 8GB LPDDR5-4800 — platada kavsharlangan, oshirib bo‘lmaydi",
   "Xotira: bu modelda 128GB UFS 3.1 yoki M.2 2242 SSD varianti bo‘ladi",
   "Ekran: 15.6\" Full HD (1920×1080), antiblik; TN (250 nit) yoki IPS (300 nit) varianti",
   "Portlar: 2 × USB-A 3.2, 1 × USB-C 3.2 (ma’lumot, zaryad 45–65W, monitor), HDMI 1.4, kartrider, 3.5mm audio",
   "Batareya: 47Wh; zaryadlovchi: 65W",
   "Og‘irligi: 1.55 kg dan; MIL-STD-810H sinovidan o‘tgan"],
  "Talabalar, maktab o‘quvchilari, internet, video va hujjatlar bilan ishlash uchun — kam byudjetda katta ekran kerak bo‘lsa.",
  ["RAM 8GB va oshirilmaydi — og‘ir dasturlar (montaj, o‘yinlar) uchun emas.",
   "Xotira 128GB — fayllarni ko‘p saqlasangiz, bulut yoki tashqi disk kerak bo‘ladi."],
  1951,
  [("Lenovo PSREF — IdeaPad Slim 3 15IAN8 spec sheet (PDF)", "https://psref.lenovo.com/syspool/Sys/PDF/IdeaPad/IdeaPad_Slim_3_15IAN8/IdeaPad_Slim_3_15IAN8_Spec.pdf"),
   ("Lenovo PSREF — IdeaPad Slim 3 15IAN8 (82XB00BMUS)", "https://psref.lenovo.com/Detail/IdeaPad_Slim_3_15IAN8?M=82XB00BMUS")]))

A.append(article("dynabook-x40g", "Dynabook Portégé X40-G: yengil biznes noutbuk", PH.get("P1891"),
  ["Dynabook (avvalgi Toshiba) Portégé X40-G — 14 dyuymli biznes noutbuk. Bizdagi nusxada 10-avlod ", b("Intel Core i5-10210U"), " protsessor."],
  ["Protsessor: Intel Core i5-10210U — 4 yadro / 8 oqim, 4.2GHz gacha, 6MB kesh, 15W",
   "RAM: DDR4-2666, 2 ta slot (zavod konfiguratsiyasida 2 × 8GB)",
   "SSD: M.2 PCIe",
   "Ekran: 14\" Full HD",
   "Portlar: HDMI, USB 3.0, 2 × USB-C, microSD kartrider",
   "Batareya: 3-cell 48Wh",
   "Wi-Fi 6 (802.11ax), Harman/Kardon karnaylar, TPM 2.0"],
  "Ofis, buxgalteriya, o‘qish va biznes uchun — ishonchli, oddiy va arzon noutbuk kerak bo‘lsa.",
  ["2 ta RAM slot bor — keyin RAM qo‘shish mumkin.",
   "10-avlod protsessor — ofis ishlari uchun yetarli, og‘ir montaj uchun emas."],
  1891,
  [("Dynabook — Portégé X40-G support va zavod konfiguratsiyasi", "https://support.dynabook.com/support/modelHome?freeText=50070046h"),
   ("Intel — Core i5-10210U specifications", "https://www.intel.com/content/www/us/en/products/sku/195436/intel-core-i510210u-processor-6m-cache-up-to-4-20-ghz/specifications.html")]))

json.dump(A, open("articles.json", "w"), ensure_ascii=False)
for x in A: print(x["key"], len(json.dumps(x["content"], ensure_ascii=False)))
