# @wellmade-online/payload-ecommerce-tpay

[![npm](https://img.shields.io/npm/v/@wellmade-online/payload-ecommerce-tpay.svg)](https://www.npmjs.com/package/@wellmade-online/payload-ecommerce-tpay)
[![license](https://img.shields.io/npm/l/@wellmade-online/payload-ecommerce-tpay.svg)](../LICENSE)
[![node](https://img.shields.io/node/v/@wellmade-online/payload-ecommerce-tpay.svg)](https://nodejs.org)

Adapter płatności Tpay dla [`@payloadcms/plugin-ecommerce`](https://payloadcms.com). Daje sklepowi na Payload CMS 3 metody płatności, z których realnie korzystają polscy klienci: BLIK, przelewy online (pay-by-link) i karty, na jednym koncie [Tpay](https://tpay.com).

Napisany pod oficjalny kontrakt `PaymentAdapter` z wtyczki, więc wpina się dokładnie tam, gdzie wbudowany adapter Stripe.

*Documentation in English: [README.md](../README.md).*

> **Przeczytaj najpierw (23 grudnia 2026)**
>
> - **Wersja 0.1.0 nie działa z wtyczką 3.90 i nowszą.** Wtyczka zmieniła sposób domykania zamówienia, więc kupujący, który zapłacił, widzi błąd (HTTP 500), a stan magazynowy zostaje nietknięty. Na wtyczce 3.90 i nowszej użyj wersji 0.2.0 albo nowszej.
> - **Wersja 0.2.0 to naprawia, ale nie potwierdziła jej jeszcze płatność w sandboksie Tpay.** Od 18 grudnia 2026 sandbox odrzuca zapytania tego projektu (HTTP 403), sprawa jest zgłoszona do Tpay. Wersja 0.2.0 jest sprawdzona na wtyczce 3.96.0 i 3.97.0 z lokalną atrapą API Tpay. Zanim przyjmiesz prawdziwe zamówienia, zrób płatność testową na własnym koncie.
>
> Wynik próby w sandboksie pojawi się w [tym pliku na GitHubie](https://github.com/s1awek/payload-ecommerce-payments/blob/master/packages/tpay/docs/README.pl.md), gdy sandbox znów zacznie odpowiadać.

## Wymagania

- Payload CMS i `@payloadcms/plugin-ecommerce` 3.90 lub nowsze (dla 3.83 do 3.89 wersja 0.1.0 tego pakietu)
- Node 20.9 lub nowszy
- Konto sprzedawcy w Tpay (sandbox: [register.sandbox.tpay.com](https://register.sandbox.tpay.com/))

Pakiet jest sprawdzany na Payloadzie i `@payloadcms/plugin-ecommerce` 3.96.0 i 3.97.0. Wtyczka przypina `payload` do dokładnej wersji we własnych zależnościach peer, więc obie idą razem; ten pakiet przyjmuje linię 3.x od 3.90.0 i nie deklaruje zgodności z 4.x.

**Dlaczego 3.90.** W 3.90.0 wtyczka przejęła domykanie zamówienia: jej `confirm-order` podaje adapterowi funkcję `finalizeOrder` i odpowiada błędem HTTP 500, jeśli adapter nie wywoła jej dokładnie raz. Wersja 0.1.0 tego pakietu powstała wcześniej, więc na 3.90 i nowszych każdy powrót kupującego kończy się błędem, a stan magazynowy zostaje nietknięty. 0.2.0 trzyma się nowego kontraktu; co zmienia aktualizacja, opisuje [CHANGELOG](../CHANGELOG.md).

## Instalacja

```bash
npm install @wellmade-online/payload-ecommerce-tpay
```

## Konfiguracja

Po stronie serwera, w konfiguracji Payloada:

```ts
import { ecommercePlugin } from '@payloadcms/plugin-ecommerce'
import { tpayAdapter, PLN } from '@wellmade-online/payload-ecommerce-tpay'

export default buildConfig({
  plugins: [
    ecommercePlugin({
      currencies: {
        defaultCurrency: 'PLN',
        supportedCurrencies: [PLN],
      },
      payments: {
        paymentMethods: [
          tpayAdapter({
            // każda wartość poniżej ma odpowiednik w zmiennych środowiskowych
            clientId: process.env.TPAY_CLIENT_ID,
            clientSecret: process.env.TPAY_CLIENT_SECRET,
            merchantId: process.env.TPAY_MERCHANT_ID,
            securityCode: process.env.TPAY_SECURITY_CODE,
            sandbox: process.env.TPAY_SANDBOX === 'true',
            payerSuccessUrl: 'https://twoj-sklep.pl/zamowienie/potwierdzenie',
            payerErrorUrl: 'https://twoj-sklep.pl/zamowienie/nieudane',
          }),
        ],
      },
    }),
  ],
})
```

**Konfigurację `access` wtyczki zostaw w spokoju, dopóki nie wiesz, czego pilnuje każda funkcja.**
Gospodarz deweloperski w [`dev/`](../dev/README.md) ustawia `isDocumentOwner: () => true` i
`publicAccess: () => true`, żeby skrypty mogły go obsłużyć bez logowania. Przeniesiona do sklepu
taka konfiguracja pozwala dowolnemu zalogowanemu klientowi założyć zamówienie samym `POST /api/orders`,
bez płacenia: wtyczka daje `orders` i `transactions` uprawnienie `create: isAdmin`, a `isAdmin` tego
gospodarza to "dowolny zalogowany użytkownik". Nic w tym adapterze nie obroni sklepu, którego własne
kolekcje przyjmują zamówienia od każdego. Zostaw domyślne ustawienia wtyczki albo napisz funkcje
access sprawdzające rolę.

Po stronie przeglądarki, tam gdzie konfigurujesz front sklepu:

```ts
import { tpayAdapterClient } from '@wellmade-online/payload-ecommerce-tpay'

const paymentMethods = [tpayAdapterClient({ label: 'BLIK, przelew, karta' })]
```

### Opcje adaptera

Każda opcja jest opcjonalna; dane dostępowe schodzą do zmiennych środowiskowych, a adapter przerywa start, jeśli `clientId` albo `clientSecret` zostanie pusty.

| Opcja | Typ | Domyślnie | Co robi |
| --- | --- | --- | --- |
| `clientId` | `string` | `TPAY_CLIENT_ID` | Identyfikator klienta OAuth z panelu Tpay (Integracja > API). |
| `clientSecret` | `string` | `TPAY_CLIENT_SECRET` | Sekret OAuth. |
| `merchantId` | `number \| string` | `TPAY_MERCHANT_ID` | Numer sprzedawcy z panelu. Wchodzi do sumy kontrolnej powiadomień. |
| `securityCode` | `string` | `TPAY_SECURITY_CODE` | Kod bezpieczeństwa powiadomień. Bez niego powiadomienia są odrzucane, nigdy przepuszczane. |
| `sandbox` | `boolean` | `TPAY_SANDBOX === 'true'` | Kieruje wszystkie wywołania do API sandboksa. |
| `notificationUrl` | `string` | `NEXT_PUBLIC_SERVER_URL` (albo `PAYLOAD_PUBLIC_SERVER_URL`) + `basePath` Next.js, jeśli jest + trasa API (`routes.api`, domyślnie `/api`) + `/payments/tpay/notifications` | Publiczny adres, pod który Tpay wysyła wynik. |
| `payerSuccessUrl` | `string` | brak | Dokąd Tpay odsyła płatnika po udanej płatności. **Ustaw go** - patrz uwaga niżej. |
| `payerErrorUrl` | `string` | brak | Dokąd Tpay odsyła płatnika po nieudanej płatności. |
| `verifyJws` | `boolean` | `true` | Sprawdza nagłówek `X-JWS-Signature` obejmujący całe ciało powiadomienia. `false` wyłącza warstwę świadomie. |
| `jwsRootCertificate` | `string` (PEM) | brak | Certyfikat główny Tpay, żeby sprawdzać też łańcuch, nie sam podpis. |
| `timeoutMs` | `number` | `15000` | Sufit na jedno wywołanie API Tpay. `0` wyłącza. |
| `cartsSlug` | `string` | `'carts'` | Slug kolekcji koszyków. Ustaw, jeśli zmieniłeś jej nazwę - wtyczka podaje własny slug do `confirmOrder`, ale nie do `initiatePayment` ani do własnych punktów adaptera. |
| `ordersSlug`, `productsSlug`, `transactionsSlug`, `variantsSlug` | `string` | `'orders'`, `'products'`, `'transactions'`, `'variants'` | Slugi pozostałych kolekcji, do których pisze domknięcie płatności. Ustaw je z tego samego powodu, jeśli zmieniłeś którąś nazwę. |
| `settlementWaitTimeoutMs` | `number` | `10000` | Jak długo powiadomienie albo odpytanie o status BLIK czeka na domknięcie, które zaczęła już druga droga. Po tym czasie powiadomienie odpowiada `FALSE` i Tpay wyśle je ponownie. |
| `apiBaseUrl` | `string` | API Tpay dla wybranego środowiska | Podmienia adres REST API. Służy do testów na lokalnej atrapie API; to, co odpowiada pod tym adresem, decyduje, czy płatność uchodzi za dokonaną, więc nie wskazuj nim niczego, czego sam nie uruchamiasz. |
| `lang` | `string` | `'pl'` | Język strony płatności Tpay. |
| `label` | `string` | `'Tpay'` | Czytelna nazwa metody płatności. |
| `groupOverrides` | `object` | brak | Nadpisania grupy pól, którą adapter dokłada do `transactions`. |

**`payerSuccessUrl` i `payerErrorUrl` ustaw świadomie.** Adapter wysyła do Tpay adresy powrotu tylko wtedy, gdy je podasz. Bez nich Tpay odeśle płatnika tam, gdzie wskazuje panel sprzedawcy, czyli poza Twój sklep, więc `confirm-order` nigdy nie zostanie wywołane. Zamówienie i tak domknie powiadomienie, razem ze zdjęciem stanu, więc po stronie sklepu nic nie przepada, ale kupujący nie zobaczy Twojej strony potwierdzenia.

### Zmiana schematu

Adapter dokłada do kolekcji `transactions` grupę pól `tpay`: `transactionId`, `title`, `paymentUrl` i `shippingAddress`. Dodanie adaptera zmienia więc schemat bazy - po instalacji uruchom swój zwykły krok migracji Payloada (`payload migrate:create`, potem `payload migrate`, albo push na dev).

**Aktualizacja z 0.1.0:** pola `tpay.stockClaimedAt` nie ma już w schemacie. Zanim migracja usunie jego kolumnę, odczytaj je raz: w 0.1.0 transakcja `succeeded` z zamówieniem i bez `stockClaimedAt` to taka, której stanu nikt nie zdjął, i nic innego tego nie zapisuje.

### Transakcje bazy danych

Domknięcie płatności to pięć zapisów: zajęcie transakcji, utworzenie zamówienia, oznaczenie koszyka jako kupionego, zdjęcie stanu i zamknięcie transakcji. To, że dzieje się raz, nie zależy od transakcji bazy wokół nich: zajęcie jest jednym zapisem warunkowym (`pending` na `processing`, tylko jeśli nikt nie zajął jej wcześniej), tym samym, którego używa wtyczka, więc druga droga, która zdąży w międzyczasie, czeka na zamówienie pierwszej zamiast pisać własne.

Transakcja bazy dokłada „wszystko albo nic". Bez niej awaria w połowie (np. produkt usunięty między kasą a zapłatą) zostawia transakcję w stanie `processing`, której żadna droga już nie domknie; własne domknięcie wtyczki zachowuje się tak samo, a taką transakcję musi dokończyć człowiek. Najpierw poszukaj zamówienia z nią powiązanego: po usuniętym produkcie zamówienie już istnieje, tylko niedokończone, a utworzenie drugiego by je podwoiło. Adapter otwiera transakcję zawsze, gdy adapter bazy ją oferuje.

**Na SQLite zostaw transakcje wyłączone, czyli domyślnie.** `@payloadcms/db-sqlite` nie otwiera żadnej, dopóki nie ustawisz `transactionOptions`. Zmierzone z tym ustawieniem na wtyczce 3.96.0: `confirm-order` wtyczki zaczyna natychmiastową transakcję zapisu, zanim wywoła adapter, i trzyma ją, gdy adapter pyta Tpay o płatność. Powiadomienie, które trafiło w to okno, dostało `SQLITE_BUSY` (i odpowiedź `FALSE`, więc Tpay by je powtórzył), a potem `SQLITE_BUSY` dostał także commit samej wtyczki i kupujący zobaczył błąd 500. Nic nie zapisało się w połowie - bez zamówienia, stan nietknięty, transakcja dalej `pending` - ale każde nałożenie się obu dróg kończy się błędem. Przebiegi po kolei, czyli zwykły przypadek, przeszły w obu ustawieniach.

### Zmienne środowiskowe

| Zmienna | Znaczenie |
|---|---|
| `TPAY_CLIENT_ID` | Identyfikator klienta OAuth, panel Tpay: Integracja > API |
| `TPAY_CLIENT_SECRET` | Sekret OAuth |
| `TPAY_MERCHANT_ID` | Numeryczny identyfikator sprzedawcy, wchodzi do sumy kontrolnej powiadomień |
| `TPAY_SECURITY_CODE` | Kod bezpieczeństwa powiadomień, panel Tpay: Powiadomienia > Bezpieczeństwo |
| `TPAY_SANDBOX` | `true` kieruje wszystkie wywołania do API sandboksa |
| `NEXT_PUBLIC_SERVER_URL` | Służy do zbudowania adresu powiadomień, gdy nie podasz go wprost |

### Limity czasu

Każde wywołanie API Tpay ma termin 15 sekund, a pobranie certyfikatu na potrzeby weryfikacji JWS krótszy, 5 sekund - ten request idzie, gdy powiadomienie czeka na odpowiedź. Dostawca, który przyjmie połączenie i zamilknie, trzymałby inaczej żądanie z kasy albo odpytanie o status BLIK tak długo, jak pozwoli hosting. Pułap dla API zmienia `timeoutMs` na adapterze; `timeoutMs: 0` wyłącza go i zostawia same limity hostingu.

### Adres powiadomień

Adapter wystawia punkt:

```
POST /api/payments/tpay/notifications
```

Pełny publiczny adres tego punktu ustaw jako adres powiadomień: albo per transakcja (adapter wysyła go z każdą tworzoną transakcją), albo w panelu Tpay. Musi być osiągalny z internetu, więc przy pracy lokalnej potrzebny jest tunel.

## Jak przebiega płatność

1. Front sklepu woła `POST /api/payments/tpay/initiate`. Adapter zapisuje transakcję w stanie `pending`, tworzy odpowiadającą jej transakcję w Tpay i zwraca `paymentUrl`.
2. Front przekierowuje klienta na `paymentUrl`.
3. Tpay pobiera płatność i wysyła powiadomienie serwer-serwer na punkt powyżej. Adapter je weryfikuje i domyka zamówienie: jedno zamówienie, zdjęty stan, koszyk oznaczony jako kupiony.
4. Klient wraca na `payerSuccessUrl`, a front woła `POST /api/payments/tpay/confirm-order` z `transactionID` zwróconym w kroku 1 **oraz z `cartID`** (a przy koszyku gościa dodatkowo z jego `secret`). Handler wtyczki odrzuca żądanie komunikatem `Cart ID is required.`, zanim w ogóle dojdzie do adaptera, a adapter potem sprawdza ten sam `secret` (albo zalogowanego właściciela) wobec potwierdzanej transakcji, więc wyślij komplet.

Kroki 3 i 4 domykają zamówienie niezależnie od siebie, w dowolnej kolejności, i żaden nie tworzy drugiego ani nie zdejmuje stanu drugi raz. To nie jest szczegół: przy płatności z przekierowaniem nie ma gwarancji, że przeglądarka w ogóle wróci. Klient potrafi zapłacić BLIKiem i zamknąć kartę.

Jeśli kupujący wróci, zanim płatność przejdzie, `confirm-order` odpowie błędem HTTP 500 (wtyczka tak odpowiada na każdą odmowę). `POST /api/payments/tpay/status` z `transactionID` (a przy koszyku gościa z `secret`) powie kasie, na czym stoi płatność, niczego nie domykając: odpowiada `status`, a gdy jest już zamówienie, także `orderID`, wyłącznie z bazy.

Zmierzone na żywych instancjach z wtyczką 3.96.0 i 3.97.0, SQLite w ustawieniach domyślnych i lokalną atrapą API Tpay: najpierw powiadomienie, najpierw kupujący, powiadomienie w trakcie, gdy `confirm-order` pytał Tpay, i najpierw odpytanie BLIK - każdy przebieg skończył się jednym zamówieniem i stanem zdjętym z 5 na 4 raz, a powtórzone `confirm-order` odpowiada `Order already confirmed`. Wersja 0.1.0 przeszła też przez prawdziwe powiadomienie z piaskownicy podpisane przez Tpay, w [`dev/`](../dev/README.md).

## BLIK na stronie sklepu (BLIK 0)

Przebieg opisany wyżej wyprowadza kupującego do Tpay, żeby tam wybrał metodę. BLIK 0 zostawia go tam, gdzie jest: sześciocyfrowy kod z aplikacji banku wpisuje w kasie sklepu i nic go nigdzie nie przenosi. Adapter rejestruje do tego dwa punkty.

| Punkt | Ciało | Odpowiada |
| --- | --- | --- |
| `POST /api/payments/tpay/blik` | `transactionID`, `blikToken`, a przy koszyku gościa `secret` | kod został wysłany |
| `POST /api/payments/tpay/blik-status` | `transactionID`, a przy koszyku gościa `secret` | `pending`, `rejected`, `paid` albo `failed` |

Zalogowany właściciel transakcji może pominąć `secret`. Każde inne żądanie dostaje HTTP 403, tak samo jak żądanie o nieznanym `transactionID`, więc punkty nie zdradzają, które identyfikatory istnieją.

1. Wywołaj `initiate` dokładnie tak jak dotąd. Zatrzymaj `transactionID`, a `paymentUrl` zignoruj, nikt go nie otwiera.
2. Pokaż pole na sześć cyfr. Adapter zdejmuje spacje i myślniki, a kod o innej długości odrzuca **zanim** cokolwiek pójdzie do Tpay, bo kod BLIK jest jednorazowy i żyje około dwóch minut.
3. Wyślij `POST /blik` z kodem, a potem odpytuj `/blik-status` co sekundę albo dwie, aż przestanie odpowiadać `pending`.

Trzy rzeczy są tu zmierzone na żywej piaskownicy, a nie założone, i każda z nich ugryzie integrację, która zgaduje:

- **Tpay odpowiada `success` na kod, który nie ma prawa być poprawny.** Dosłowny kod `abcdef` wrócił jako `result: success` z płatnością w toku. Odpowiedź na `/blik` znaczy więc „żądanie doszło", nigdy „klient zapłacił". Ten adapter nigdy nie ogłasza na jej podstawie zapłaty.
- **Odrzucony kod nie zmienia statusu transakcji.** Zostaje `pending`, a jedynym śladem odmowy jest `paymentErrorCode` przy ostatniej pozycji `payments.attempts`. Zmierzone kodem `000000`, który dał błąd `63` przy transakcji nadal opisanej jako `pending`. `/blik-status` czyta tę pozycję i odpowiada `rejected`, dzięki czemu kasa może poprosić o kolejny kod zamiast zostawiać kupującego przy kręcącym się kółku. Płatność zostaje otwarta, a następny kod idzie do tej samej transakcji, bez drugiego zamówienia i bez drugiej transakcji.
- **Te punkty nie idą przez `confirm-order` wtyczki.** Tamten handler odpowiada na każdą odmowę, także na „jeszcze nie zapłacone", tym samym błędem HTTP 500, którego pętla nie odróżni od awarii. Gdy Tpay zgłasza płatność jako zakończoną, `/blik-status` domyka ją tym samym zapisem warunkowym, którego używa wtyczka, tak jak powiadomienie serwer-serwer: jedno zamówienie i stan zdjęty raz, niezależnie od tego, czy pierwsze dotrze odpytanie, powiadomienie czy `confirm-order`. Kasa nie zdejmuje stanu sama.

Cała ścieżka przechodzi na prawdziwej instancji Payloada z wpiętą wtyczką w [`dev/`](../dev/README.md), razem z odmową: dobry kod przestawia płatność na `paid` z jednym zamówieniem, kod odrzucony daje `rejected` i zostawia płatność otwartą, a kolejny kod wysłany do tej samej płatności domyka ją.

## Czego adapter nie przyjmuje

Punkt odbioru powiadomień to publiczny adres, więc wszystko w nim jest napisane przy założeniu, że ktoś spróbuje podszyć się pod zapłaconą transakcję.

- **Suma kontrolna.** Każde powiadomienie niesie md5 policzone z identyfikatora sprzedawcy, numeru transakcji, kwoty, pola `tr_crc` i kodu bezpieczeństwa. Powiadomienie bez zgodnej sumy dostaje HTTP 400 i nie tworzy zamówienia. Brak konfiguracji też jest odmową, nigdy cichym przepuszczeniem.
- **Czego suma NIE obejmuje.** Te pięć składników to cały przepis, więc `tr_status`, `tr_paid`, `tr_currency`, `tr_email` i `test_mode` zostają poza nim: zmiana któregokolwiek z nich nie psuje sumy. Dwa z nich, `tr_status` i `tr_paid`, to dokładnie te pola, z których adapter odczytuje, że zamówienie jest opłacone. Suma potwierdza więc, **której** transakcji dotyczy wiadomość, a nie **co się z nią stało**. Zmierzone na prawdziwym powiadomieniu z piaskownicy, przypięte testem `test/notification-shape.test.js`.
- **Podpis JWS.** Druga warstwa, **włączona domyślnie**, i jedyna obejmująca całe ciało razem z polami wymienionymi wyżej. Powiadomienie bez poprawnego nagłówka `X-JWS-Signature` dostaje HTTP 400. Certyfikat pobierany jest wyłącznie z hosta Tpay właściwego dla bieżącego środowiska, więc podstawiony `x5u` wskazujący gdziekolwiek indziej odpada, zanim poleci jakiekolwiek żądanie wychodzące. Podanie `jwsRootCertificate` dokłada sprawdzenie łańcucha do korzenia Tpay. `verifyJws: false` wyłącza tę warstwę, przez co opłacone zamówienie dzieli od każdego, kto trafi na ten punkt, tylko jedno wyciekłe ciało powiadomienia - rób to świadomie.
- **`test_mode` nie jest znacznikiem środowiska.** Powiadomienie z piaskownicy przychodzi z `test_mode=0`. Nie rozstrzygaj po tym polu, czy ruch jest testowy - do tego służy własna konfiguracja.
- **Niedopłata.** Przy zwykłym przelewie kwotę wpisuje płatnik. Jeśli wpłynie mniej, niż wynosi zamówienie, zamówienie nie powstaje, a transakcja zostaje w stanie `pending` z wpisem w logu. Tak samo odrzucana jest transakcja, której własnej kwoty nie da się odczytać jako liczby dodatniej: porównanie, którego nie da się wykonać, nie może meldować, że nic nie zalega.
- **Stan płatności bierzemy z API Tpay, nigdy z przeglądarki.** Adres powrotu jest po stronie klienta i da się go otworzyć ręcznie, więc `confirm-order` pyta Tpay, co się faktycznie stało.
- **Dowód zapłaty musi dotyczyć tej konkretnej transakcji.** `confirm-order` i `/blik-status` pytają Tpay o identyfikator transakcji zapisany na dokumencie, nigdy o ten podany w żądaniu, a odpowiedź `correct` liczy się tylko wtedy, gdy Tpay zgłasza tę samą kwotę i walutę co dokument. Bez tego kupujący mógłby zapłacić za tanią transakcję i przedstawić tę zapłatę jako dowód dla drogiej. Niezgodność jest odrzucana, tak samo jak odpowiedź API bez podanej kwoty w ogóle: zmiana kształtu API głośno zatrzymuje sprzedaż, zamiast przepuszczać wszystko bez sprawdzenia.
- **Nikt nie potwierdza transakcji, której nie potrafi udowodnić, że jest jego.** Identyfikatory transakcji to kolejne liczby całkowite, a lokalne API Payloada omija kontrolę dostępu kolekcji, więc `confirm-order` stosuje tę samą bramkę co punkty BLIK: żądanie musi pochodzić od zalogowanego właściciela transakcji albo nieść `secret` koszyka. Ta bramka stoi też przed odpowiedzią "already confirmed", więc `accessToken` zamówienia nigdy nie trafia do obcego, który zgadł identyfikator. Identyfikator, który do niczego nie pasuje, dostaje ten sam komunikat i ten sam HTTP 403 co cudzy, więc po punkcie nie da się przejść zakresem i ustalić, które transakcje istnieją; tak samo jest, gdy koszyk wskazany przez transakcję został skasowany - kto nie potrafi udowodnić, że płatność jest jego, dostaje odmowę, a nie 500.
- **Adres z transakcji wygrywa.** Zamówienie powstaje z e-mailem klienta zapisanym przy `initiate`. E-mail podany w późniejszym żądaniu uzupełnia lukę tylko wtedy, gdy transakcja go nie ma, więc znajomość czyjegoś identyfikatora transakcji nie pozwala przejąć jego zamówienia.
- **Za te same produkty w koszyku płaci się raz.** Kupujący, który zapłacił i nie wrócił do sklepu, dalej ma opłacone produkty w koszyku, a `initiatePayment` odmawia pobrania za nie pieniędzy drugi raz. Wtyczka po każdym zakupie używa dalej tego samego koszyka z ustawionym `purchasedAt`, więc samo pole nie rozstrzyga: za produkt dodany do koszyka po zakupie można zapłacić, za ten, który był w nim w chwili zapłaty, nie, także gdy później zwiększono jego ilość. Kupujący musi go usunąć i dodać jeszcze raz. Wywołuj `clearCart()` po odpowiedzi `confirm-order`, tak jak robi to szablon Payload, wtedy dotyczy to tylko kupujących, którzy nie wrócili do sklepu. Czas dodania pozycji czytany jest z identyfikatora wiersza, który nadaje Payload (ObjectId zawiera czas); jeśli sklep nadaje wierszom koszyka własne identyfikatory, po ustawieniu `purchasedAt` każda pozycja liczy się jako opłacona. Płatności rozpoczęte przed opłaceniem koszyka nie są wycofywane: gdy kupujący opłaci dwie, każda dostaje własne zamówienie i zdejmuje stan, a zwrot nadwyżki należy do Ciebie. Flagę czytamy z bazy, nie z przekazanego obiektu koszyka: punkt wtyczki wczytuje koszyk bez `purchasedAt`, więc kontrola na tym, co przekazuje, nigdy by nie zadziałała. Jeśli kolekcja koszyków ma inną nazwę, podaj adapterowi jej slug w `cartsSlug` - wtyczka przekazuje swój slug do `confirmOrder`, ale nie do `initiatePayment`. Koszyk, którego nie da się odczytać, zostawia ostrzeżenie w logu i nie blokuje zakupu; to nie jest dowód drugiej płatności.
- **Błędy zostawiają szczegóły w logu.** Wszystko, co nie jest zamierzoną odpowiedzią (`403`, `409`), wraca z punktów BLIK jako stały komunikat; treść wyjątku źródłowego, łącznie ze ścieżkami API Tpay i kodami statusów, trafia wyłącznie do loggera Payloada.

## Kwoty

Payload trzyma pieniądze w jednostkach podrzędnych (grosze, liczba całkowita), Tpay oczekuje wartości dziesiętnych. W drodze na zewnątrz i dla każdej wartości, która przychodzi napisem - treść powiadomienia, `tr_paid`, `tr_amount` - konwersja to samo przestawianie cyfr: napisy dopełniane i cięte, nic nie jest dzielone ani mnożone, bo rozjazd o jeden grosz zmienia sumę kontrolną i płatność zostaje odrzucona bez czytelnego powodu.

Wyjątkiem jest REST API i warto o nim wiedzieć. `GET /transactions/{id}` zwraca `amount` jako liczbę JSON, więc do pakietu wartość trafia już zmiennoprzecinkowa; `apiAmountToMinor` skaluje ją przez `Math.round(value * 10 ** decimals)`. To zaokrąglanie, nie arytmetyka ścisła, i przy dwóch miejscach po przecinku jest dokładne dla każdej kwoty, jaką sklep realnie policzy - błąd iloczynu zostaje daleko poniżej połowy jednostki, która zaokrągliłaby się do złej liczby całkowitej. `test/amount.test.js` przypina te wartości, zamiast kazać brać to na słowo.

```ts
import { minorToDecimalString, decimalStringToMinor } from '@wellmade-online/payload-ecommerce-tpay'

minorToDecimalString(1999) // '19.99'
decimalStringToMinor('19.99') // 1999
```

**Tylko waluty dwucyfrowe.** Każda konwersja zakłada tu jednostkę podrzędną o dwóch miejscach po przecinku - to domyślna wartość ISO 4217 i tak jest dla wszystkiego, co rozlicza Tpay (PLN, EUR, USD, GBP). Waluta o innym wykładniku - jen nie ma miejsc po przecinku, dinar kuwejcki ma trzy - zostaje odrzucona przez `initiatePayment` głośnym błędem, zamiast zostać przeliczona o rząd wielkości za nisko; ta sama tabela pilnuje kontroli na drodze powrotnej, więc taka waluta nie przejdzie przez bramkę kwoty dzięki temu, że obie strony pomyliły się tak samo. Usuń ją z `supportedCurrencies` wtyczki.

## Znane ograniczenia

- **Stan magazynowy może zejść poniżej zera.** Domknięcie zdejmuje stan tak jak wtyczka, zwykłym
  odjęciem: nic nie odrzuca płatności dlatego, że półka opustoszała między kasą a zapłatą. Dwóch
  kupujących płacących naraz za ostatnią sztukę dostanie po zamówieniu.
- **Powiadomienie czeka na drugą drogę i to czekanie ma sufit.** Gdy `confirm-order` kupującego
  zajął już transakcję, powiadomienie czeka na jego zamówienie najwyżej `settlementWaitTimeoutMs`
  (10 sekund), potem odpowiada `FALSE` i resztę zostawia ponownej wysyłce z Tpay. Sklep, w którym
  domknięcie trwa zwykle dłużej, powinien ten czas podnieść.
- **Chargeback zmienia transakcję, nie zamówienie.** Powiadomienie `CHARGEBACK` ustawia transakcję
  na `refunded`, a zamówienie zostawia w stanie `processing`. Sklep, który obserwuje wyłącznie
  zamówienia, nie zobaczy, że pieniądze wróciły - obserwuj status transakcji albo dodaj hak, który
  go odzwierciedla.
- **Zajęcie transakcji omija haki kolekcji.** To jeden zapis warunkowy przez adapter bazy
  (`db.updateOne` z opcją `atomic`), dokładnie tak jak robi to wtyczka, bo wyszukanie, a potem zapis,
  zostawia okno, w którym obie drogi tworzą zamówienie. Haki na `transactions` nie widzą przejścia na
  `processing`; widzą końcowy zapis na `succeeded`. Transakcja, której płatność przeszła po
  rozliczonej odmowie (`failed`, `expired`, `cancelled`), wraca tą samą drogą na `pending`, zanim
  zostanie domknięta, więc późna wpłata nie kosztuje kupującego zamówienia.
- **Zamówienie powstaje z transakcji, nie z koszyka.** Pozycje, kwota, waluta i adres dostawy
  pochodzą z migawki zrobionej w chwili rozpoczęcia płatności. Koszyk daje się edytować po
  `initiate` (druga karta, powolny kupujący), więc obie listy mogą się różnić; zamówienie i stan
  idą za tym, za co zapłacono.
- **`secret` koszyka gościa wydaje wtyczka raz, przy zakładaniu koszyka.** Nie ma rotacji i adapter
  jej nie dokłada: kto ma kopię, udowodni ten koszyk aż do zakupu - i właśnie dlatego sekret nie może
  wędrować w adresie URL, w linii logu ani w zdarzeniu analitycznym. Trzymaj go tam, gdzie żyje
  koszyk, i wysyłaj wyłącznie w ciele żądania.
- Płatności cykliczne, tokenizacja kart, transakcje marketplace i zwroty przez API nie są zaimplementowane.

## Praca nad pakietem

```bash
npm install
npm test     # najpierw budowanie, potem suita
```

Suita chodzi offline, na atrapach i danych testowych: konto Tpay nie jest do niej potrzebne. Certyfikaty do testów podpisu powstają w trakcie testu przez `openssl`, więc żaden klucz prywatny nie leży w repozytorium.

### Sklep demo

W [`dev/`](../dev/README.md) stoi prawdziwa instancja Payloada z `@payloadcms/plugin-ecommerce` i tym adapterem, a obok sklep do przeklikania: katalog, koszyk i kasa z polem na sześciocyfrowy kod BLIK obok przycisku „zapłać na stronie Tpay". Panel z boku pokazuje, co każdy krok realnie zapisał w bazie. Na tym mierzono zachowania opisane w tym pliku i tędy najszybciej zobaczyć adapter w działaniu przed wpięciem go do własnego sklepu.

```bash
npm install && npm run build          # host importuje zbudowane ../dist
cd dev
pnpm install
export TPAY_CLIENT_ID=... TPAY_CLIENT_SECRET=... TPAY_MERCHANT_ID=... TPAY_SECURITY_CODE=...
export NEXT_PUBLIC_SERVER_URL=https://<publiczny tunel na 127.0.0.1:8099>
node --import tsx shop.mts            # potem otwórz http://127.0.0.1:8099/
```

Wystarczą dane z sandboksa; host sam ustawia `sandbox: true`. Ścieżka BLIK nie potrzebuje tunelu, bo stan płatności odczytuje pytaniem do Tpay, a nie czekaniem na powiadomienie; ścieżka z przekierowaniem potrzebuje, bo Tpay dostarcza wynik żądaniem serwer-serwer, które nigdy nie trafi pod adres lokalny. `dev/README.md` opisuje tunel, gotowe przebiegi dla przyjętego i odrzuconego kodu BLIK oraz kontrolę instrumentu, którą robi się, zanim uzna się ciszę na punkcie powiadomień za wynik.

Konfiguracja `access` w `dev/payload.config.ts` jest świadomie otwarta na oścież, żeby skrypty mogły sterować instancją bez logowania. Nie kopiuj jej do sklepu; sekcja o konfiguracji wyżej mówi dlaczego.

## Kto to napisał

Adapter napisało i utrzymuje [Wellmade](https://wellmade.online), studio budujące sklepy na Payloadzie i w headless commerce. Powstał z potrzeby: sklep na Payloadzie stoi na produkcji, a Stripe nie daje metod płatności, z których realnie korzystają polscy kupujący.

Braki są wypisane wyżej w sekcji o ograniczeniach; zgłoszenia i pull requesty są mile widziane, praca zlecona nad tym pakietem też jest możliwa.

## Licencja

MIT - patrz [LICENSE](../LICENSE). Copyright (c) 2026 Wellmade.
