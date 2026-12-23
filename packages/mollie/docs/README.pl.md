# @wellmade-online/payload-ecommerce-mollie

Adapter płatności Mollie dla [`@payloadcms/plugin-ecommerce`](https://payloadcms.com). Daje sklepowi na Payload CMS 3 metody płatności z konta [Mollie](https://www.mollie.com) (karty, BLIK, Przelewy24, iDEAL, Bancontact, PayPal, przelew bankowy i [kolejne](#metody-płatności)) przez stronę płatności hostowaną przez Mollie.

Mollie jest znakiem towarowym Mollie B.V. To pakiet społecznościowy, a nie oficjalny produkt Mollie; nie jest powiązany z Mollie B.V. ani przez nią wspierany.

Napisany pod oficjalny kontrakt `PaymentAdapter` wtyczki, więc wpina się dokładnie tam, gdzie wbudowany adapter Stripe.

*English documentation: [README.md](../README.md).*

## Metody płatności

Strona Mollie pokazuje kupującemu wszystkie metody włączone na Twoim koncie Mollie dla danej waluty i kwoty. Metodę włącza się w panelu Mollie, w sklepie nic się nie zmienia. Kupujący płaci na stronie Mollie, a adapter odczytuje tylko status, kwotę i walutę płatności, dla każdej metody tak samo.

| | Metody |
| --- | --- |
| Opłacone od początku do końca w trybie testowym Mollie | karty, BLIK, Przelewy24, iDEAL (razem z Wero), Bancontact, PayPal, przelew SEPA, EPS, KBC/CBC, Belfius, Pay by Bank, TWINT, Swish, MB WAY, Multibanco |
| Ten sam przebieg, jeszcze przez nas nieopłacone | Apple Pay, Google Pay, MyBank, Satispay, karty podarunkowe |
| Jeszcze nieobsługiwane | Klarna, Billie, Riverty, Billink i vouchery: Mollie przyjmuje je tylko z listą pozycji zamówienia, której ten adapter nie wysyła. Gdy Klarna jest włączona na koncie, strona Mollie ją pomija, a pozostałe metody działają |

- **Decyduje waluta.** Sklep w PLN dostaje karty, BLIK i Przelewy24; iDEAL, Bancontact i większość pozostałych wymaga EUR, TWINT CHF, a Swish SEK. Paczka eksportuje `PLN` i `EUR`; każdą inną walutę z dwoma miejscami po przecinku wpisuje się w `supportedCurrencies` wtyczki jako `{ code: 'CHF', decimals: 2, label: 'Frank szwajcarski', symbol: 'CHF' }`.
- **PayPal.** Strona testowa Mollie nie pokazała go na liście metod; płatność przeszła z `method: 'paypal'` ustawionym w adapterze. Jeśli Twoi kupujący go nie widzą, sprawdź najpierw, czy w panelu Mollie jest [podpięte firmowe konto PayPal](https://help.mollie.com/hc/en-us/articles/213856625-How-do-I-activate-PayPal-and-link-it-to-my-Mollie-account-).
- **Przelew bankowy trwa kilka dni.** Płatność jest w Mollie otwarta przez dwa tygodnie, a transakcja zostaje `pending`; zamówienie powstaje, gdy pieniądze dotrą. Kupujący, który wróci wcześniej, powinien przeczytać na stronie powrotu, że sklep czeka na przelew.
- **Tryb testowy zaczyna od zestawu domyślnego.** Dopóki na profilu strony nie włączono żadnej metody, klucz testowy pokazuje najpopularniejsze metody Mollie. Pierwsza włączona metoda zastępuje ten zestaw, więc włącz wszystkie, które chcesz sprawdzić.

## Wymagania

- Payload CMS i `@payloadcms/plugin-ecommerce` 3.90 lub nowsze, linia 3.x
- Node 20.9 lub nowszy
- Konto Mollie z kluczem API: `test_...` w trybie testowym, `live_...` dla prawdziwych płatności (panel Mollie: Developers > API keys)

Testowany na Payload i `@payloadcms/plugin-ecommerce` 3.90.0, 3.96.0 i 3.97.0. Wtyczka przypina `payload` do dokładnej wersji we własnych zależnościach równorzędnych, więc obie paczki zawsze idą razem; ten pakiet przyjmuje linię 3.x od 3.90.0 i nie deklaruje zgodności z 4.x. W 3.90.0 wtyczka przejęła rozliczanie zamówienia przez callback `finalizeOrder`, na którym ten adapter się opiera.

## Instalacja

```bash
npm install @wellmade-online/payload-ecommerce-mollie
```

## Konfiguracja

Po stronie serwera, w konfiguracji Payload:

```ts
import { ecommercePlugin } from '@payloadcms/plugin-ecommerce'
import { EUR, mollieAdapter, PLN } from '@wellmade-online/payload-ecommerce-mollie'

export default buildConfig({
  plugins: [
    ecommercePlugin({
      currencies: {
        defaultCurrency: 'PLN',
        supportedCurrencies: [PLN, EUR],
      },
      payments: {
        paymentMethods: [
          mollieAdapter({
            // gdy brak, czytany jest MOLLIE_API_KEY
            apiKey: process.env.MOLLIE_API_KEY,
            // dokąd Mollie odsyła kupującego po płatności; adapter dopisuje ?transactionID=...
            redirectUrl: 'https://twoj-sklep.example/checkout/return',
          }),
        ],
      },
    }),
  ],
})
```

**Nie zmieniaj konfiguracji `access` wtyczki, jeśli nie wiesz, czego pilnuje każda funkcja.** Wtyczka daje kolekcjom `orders` i `transactions` `create: isAdmin`; sklep, w którym `isAdmin` odpowiada „każdy zalogowany”, pozwala dowolnemu kupującemu założyć zamówienie zwykłym `POST /api/orders`, bez płacenia, i żaden adapter płatności przed tym nie obroni. Zostaw ustawienia domyślne wtyczki albo napisz funkcje dostępu, które sprawdzają rolę.

Po stronie klienta, tam gdzie konfigurujesz sklep:

```ts
import { mollieAdapterClient } from '@wellmade-online/payload-ecommerce-mollie'

const paymentMethods = [mollieAdapterClient({ label: 'Karta, BLIK, Przelewy24' })]
```

### Opcje adaptera

| Opcja | Typ | Domyślnie | Co robi |
| --- | --- | --- | --- |
| `apiKey` | `string` | `MOLLIE_API_KEY` | Klucz API Mollie. Prefiks decyduje o trybie: `test_` albo `live_`. Cokolwiek innego (token dostępu organizacji, literówka) zatrzymuje sklep przy starcie. |
| `redirectUrl` | `string` | brak, **wymagane** | Dokąd Mollie odsyła kupującego, z płatnością czy bez. Adapter dopisuje `transactionID=<id>`, zachowując Twoje parametry. W trakcie developmentu może to być adres lokalny: idzie za nim tylko przeglądarka kupującego. |
| `cancelUrl` | `string` | brak | Dokąd Mollie odsyła kupującego, który anuluje płatność na jej stronie. Bez tej opcji Mollie używa `redirectUrl`. |
| `webhookUrl` | `string` | `NEXT_PUBLIC_SERVER_URL` (albo `PAYLOAD_PUBLIC_SERVER_URL`) + `basePath` Next.js, jeśli jest + trasa API (`routes.api`, domyślnie `/api`) + `/payments/mollie/webhook` | Publiczny adres, na który Mollie zgłasza zmiany płatności. Zobacz [Adres webhooka](#adres-webhooka). |
| `description` | `({ cartID, transactionID }) => string` | `Order <cartID>` | Tekst widoczny dla kupującego na stronie Mollie i na wyciągu. Przycinany do 255 znaków, limitu Mollie. |
| `locale` | `string` | wybór Mollie na podstawie przeglądarki | Język strony Mollie, np. `pl_PL`, `en_US`. |
| `method` | `string \| string[]` | brak (Mollie pokazuje wszystkie metody konta) | Zawęża metody na stronie Mollie, np. `['blik', 'przelewy24']`. |
| `timeoutMs` | `number` | `15000` | Limit czasu zapytania do API Mollie wysyłanego, gdy kupujący czeka (utworzenie płatności, potwierdzenie zamówienia). `0` wyłącza limit. |
| `webhookTimeoutMs` | `number` | `8000` | Limit czasu zapytania, które webhook wysyła do Mollie. Krótki, bo Mollie daje wywołaniu webhooka łącznie 15 sekund. |
| `settlementWaitTimeoutMs` | `number` | `5000` | Jak długo webhook czeka na rozliczenie rozpoczęte już przez powrót kupującego. Po tym czasie webhook odpowiada błędem i Mollie wywołuje go ponownie. |
| `cartsSlug` | `string` | `'carts'` | Slug kolekcji koszyków. Ustaw, jeśli zmieniłeś jej nazwę: wtyczka przekazuje swój slug do `confirmOrder`, ale nie do `initiatePayment` ani do własnych endpointów adaptera. |
| `ordersSlug`, `productsSlug`, `transactionsSlug`, `variantsSlug` | `string` | `'orders'`, `'products'`, `'transactions'`, `'variants'` | Slugi pozostałych kolekcji, do których pisze rozliczenie. Ustaw, jeśli którąś przemianowałeś, z tego samego powodu. |
| `apiBaseUrl` | `string` | `https://api.mollie.com/v2` | Zastępuje adres API. Przeznaczone do testów z lokalną atrapą API; to, co odpowiada pod tym adresem, decyduje, czy płatność uznano za dokonaną, więc nigdy nie kieruj go na nic, czego sam nie uruchamiasz. |
| `label` | `string` | `'Mollie'` | Czytelna nazwa metody płatności. |
| `groupOverrides` | `object` | brak | Nadpisania grupy pól, którą adapter dodaje do `transactions`. |

### Zmiana schematu

Adapter dodaje do kolekcji `transactions` wtyczki grupę pól `mollie`: `paymentId` (z indeksem), `mode`, `checkoutUrl` i `shippingAddress`, wszystkie tylko do odczytu w panelu. Dodanie adaptera zmienia więc schemat bazy: po instalacji uruchom zwykły krok migracji Payload (`payload migrate:create`, potem `payload migrate`, albo push w trybie dev).

### Transakcje bazy danych

Rozliczenie płatności to pięć zapisów: zajęcie transakcji, utworzenie zamówienia, oznaczenie koszyka jako kupionego, zdjęcie stanu magazynu, zamknięcie transakcji. „Dokładnie raz” nie zależy od transakcji bazy wokół nich: zajęcie to jeden zapis warunkowy (`pending` na `processing`, tylko jeśli nikt nie zajął jej wcześniej), ten sam, którego używa wtyczka, więc druga ścieżka, która dotrze w międzyczasie, czeka na zamówienie pierwszej zamiast pisać własne. Transakcja bazy dodaje „wszystko albo nic”: adapter otwiera ją zawsze, gdy adapter bazy ją oferuje.

**Na SQLite zostaw transakcje wyłączone, jak domyślnie.** Z ustawionym `transactionOptions` endpoint `confirm-order` wtyczki trzyma transakcję zapisu, gdy adapter pyta operatora o płatność, a webhook, który przyjdzie w tym oknie, kończy się `SQLITE_BUSY`. Zmierzone na pakiecie Tpay z tej samej rodziny, który dzieli kod rozliczenia; nic nie zapisało się w połowie, ale każde nałożenie się ścieżek kończy się błędem.

Koszt pracy bez transakcji bazy: awaria w połowie domknięcia (baza znika po zajęciu transakcji albo produkt zostaje usunięty między kasą a zapłatą) zostawia transakcję w stanie `processing`, której żadna droga już nie domknie. Ponowienia webhooka Mollie i powrót kupującego kończą się błędem, a płatność musi dokończyć człowiek. Najpierw poszukaj zamówienia powiązanego z tą transakcją: po usuniętym produkcie zamówienie już istnieje, tylko niedokończone (koszyk nieoznaczony, stan niezdjęty), a utworzenie drugiego by je podwoiło. Nowe zamówienie twórz tylko wtedy, gdy żadnego nie ma. Własne domknięcie wtyczki zachowuje się tak samo. Zmierzone raz na SQLite z wywołaną awarią bazy (przebieg odbiorczy, grudzień 2026). Obserwuj transakcje, które zostają w `processing` dłużej niż kilka minut; na Postgresie włącz transakcje.

### Zmienne środowiskowe

| Zmienna | Znaczenie |
|---|---|
| `MOLLIE_API_KEY` | Klucz API, `test_...` albo `live_...` |
| `NEXT_PUBLIC_SERVER_URL` | Publiczny adres sklepu; gdy `webhookUrl` nie jest ustawiony, z niego powstaje adres webhooka. Gdy jest pusty, czytany jest `PAYLOAD_PUBLIC_SERVER_URL`. |

### Limity czasu

Każde zapytanie do API Mollie ma limit: 15 sekund dla zapytań, na które czeka kupujący, 8 sekund dla zapytania webhooka. Mollie uznaje wywołanie webhooka za nieudane po 15 sekundach, więc własny odczyt webhooka (8 s) plus najdłuższe czekanie na rozliczenie już trwające (5 s) mieszczą się w tym limicie. Inaczej operator, który przyjmie połączenie i zamilknie, trzymałby zapytanie kupującego tak długo, jak pozwoli hosting.

### Adres webhooka

Adapter montuje:

```
POST /api/payments/mollie/webhook
```

i wysyła pełny adres z każdą tworzoną płatnością, więc w panelu Mollie nie trzeba niczego ustawiać. Adres musi być osiągalny z publicznego internetu. Mollie od razu odrzuca webhook na `localhost`, a adresu prywatnego po prostu nigdy nie osiąga, co jest gorsze: płatności startują, a ich wynik nigdy nie przychodzi. Dlatego adapter odmawia rozpoczęcia płatności, gdy adresu webhooka brak albo wskazuje on `localhost`, nazwę `.local` albo prywatny, pętli zwrotnej lub link-local adres IP, z komunikatem, które ustawienie poprawić. W trakcie developmentu użyj tunelu (np. `cloudflared tunnel --url http://127.0.0.1:3000`) i ustaw `NEXT_PUBLIC_SERVER_URL` na jego adres.

Sprawdzenie odbywa się przy starcie płatności, nie przy starcie sklepu, więc `payload generate:types` i podobne polecenia działają z lokalnym `NEXT_PUBLIC_SERVER_URL`.

### Tryb testowy i produkcyjny

Decyduje klucz: klucz `test_` tworzy płatności testowe, klucz `live_` prawdziwe. Niczego więcej nie trzeba przełączać. Każda płatność zgłaszana przez Mollie niesie swój tryb, a płatność w trybie innym niż tryb klucza nigdy nie zamyka zamówienia, w żadną stronę. Ze zwykłym kluczem Mollie w ogóle nie zwraca płatności drugiego trybu; sprawdzenie to drugi zamek na wypadek odpowiedzi API przepuszczonej przez pośrednika albo podrobionej.

W trybie testowym strona Mollie pozwala wybrać wynik (paid, failed, canceled, expired) po wyborze metody; przy karcie najpierw prosi o jeden z testowych numerów kart Mollie, które sama wyświetla, a przy Przelewy24 o e-mail kupującego. Trzy rzeczy zmierzone w tym trybie warto znać, zanim powstanie strona powrotu:

- **Bez ustalonej `method` wynik inny niż „paid” nie jest ostateczny.** Wybór failed, canceled albo expired odsyła kupującego do listy metod Mollie, a płatność zostaje `open`: można jeszcze zapłacić inaczej. Dopiero płatność utworzona dla jednej metody (np. `method: 'blik'`) kończy się na tym wyborze i odsyła kupującego do sklepu.
- **„Previous page” na liście metod Mollie odsyła kupującego na `redirectUrl`, zwykle z płatnością anulowaną.** W ostatnim przebiegu odbiorczym (grudzień 2026) Mollie anulowała ją we wszystkich sześciu próbach; po odrzuconej próbie zapłaty zostawała `open`, aż ktoś ją opłaci albo wygaśnie. Strona powrotu musi obsłużyć oba przypadki: płatność zakończoną i jeszcze oczekującą. W obu koszyk zostaje gotowy do użycia i kupujący może zacząć nową płatność.
- **Wygasła płatność w ogóle nie odsyła kupującego.** Mollie zostawia go na swojej stronie; zgłasza ją tylko webhook.

## Jak przebiega płatność

1. Sklep wywołuje `POST /api/payments/mollie/initiate` (z `cartID`, `customerEmail` i, dla koszyka gościa, `secret` koszyka). Adapter zapisuje transakcję `pending`, tworzy płatność w Mollie i zwraca `paymentUrl`, `transactionID` i `molliePaymentID`.
2. Sklep przekierowuje kupującego na `paymentUrl`.
3. Mollie wywołuje webhook z identyfikatorem płatności. Adapter odczytuje płatność z API Mollie i jeśli jest opłacona na właściwą kwotę, rozlicza zamówienie: jedno zamówienie, zdjęty stan magazynu, koszyk oznaczony jako kupiony.
4. Mollie odsyła kupującego na `redirectUrl?transactionID=...`, a sklep wywołuje `POST /api/payments/mollie/confirm-order` z tym `transactionID`, **z `cartID`** i z `secret` koszyka gościa. Handler wtyczki odrzuca zapytanie bez `cartID`, zanim dotrze ono do adaptera, a adapter sprawdza `secret` (albo zalogowanego właściciela) wobec potwierdzanej transakcji.

Kroki 3 i 4 oba kończą zamówienie, niezależnie od tego, który dotrze pierwszy, i żaden nie tworzy drugiego ani nie zdejmuje stanu dwa razy. To ważne, bo przeglądarka może nigdy nie wrócić: kupujący może zapłacić i zamknąć kartę.

Jeśli kupujący wróci, zanim Mollie uzna płatność za opłaconą, `confirm-order` odpowiada HTTP 500 (wtyczka tak odpowiada na każdą odmowę). `POST /api/payments/mollie/status` z `transactionID` (i `secret` dla koszyka gościa) mówi sklepowi, na czym stoi płatność, niczego nie rozliczając: odpowiada `status`, a gdy jest zamówienie, także `orderID`, wyłącznie z bazy. Przy włączonych transakcjach bazy (Postgres) wtyczka wycofuje to, co zapisał odrzucony `confirm-order`, więc płatność nieudana, anulowana albo wygasła ma tam `pending`, dopóki webhook Mollie nie zapisze jej końca.

Zmierzone w trybie testowym Mollie na prawdziwej instancji Payload 3.96.0 z SQLite, z webhookiem wysyłanym przez samą Mollie na publiczny adres tunelu: płatności kartą, BLIK-iem i Przelewy24, webhook pierwszy i powrót pierwszy, anulowanie, odmowa i wygaśnięcie. Każda opłacona płatność skończyła się jednym zamówieniem i stanem magazynu zdjętym raz, z 5 na 4. Tabela z dokładnymi odpowiedziami jest w `docs/mollie-e2e.md` w repozytorium źródłowym.

### Statusy

| Status Mollie | Transakcja | Zamówienie |
|---|---|---|
| `open`, `pending`, `authorized` | zostaje `pending` | jeszcze brak |
| `paid` | `succeeded` | utworzone raz |
| `paid`, w całości zwrócona albo obciążona zwrotnie (chargeback) | `refunded` | zostaje bez zmian |
| `canceled` | `cancelled` | brak |
| `expired` | `expired` | brak |
| `failed` | `failed` | brak |

Transakcja zamknięta jako `failed`, `cancelled` albo `expired`, którą Mollie później zgłosi jako opłaconą, zostaje ponownie otwarta i rozliczona: pobrane pieniądze nigdy nie zostają bez zamówienia. Transakcja `succeeded` może przejść tylko na `refunded`.

## Czego adapter nie przyjmie

Webhook to publiczny adres, więc wszystko w nim zakłada, że ktoś spróbuje podrobić płatność.

- **Treść webhooka to wskazówka, nie dowód.** Webhook Mollie niesie jedno pole, `id=tr_...`, bez podpisu. Adapter używa go tylko do tego, by wiedzieć, o którą płatność zapytać, a status, kwotę, walutę i tryb czyta z API Mollie własnym kluczem sklepu. Obcy może sprawić, że endpoint zapyta Mollie o jakiś identyfikator, i nic więcej: identyfikator, którego ten klucz nie odczyta, albo taki, który nie pasuje do żadnej transakcji, dostaje 200 bez skutku.
- **Stan płatności pochodzi z API Mollie, nigdy z przeglądarki.** Adres powrotu jest po stronie przeglądarki i każdy może go otworzyć ręcznie, więc `confirm-order` pyta Mollie, co się stało.
- **Dowód płatności musi dotyczyć tej transakcji.** `confirm-order` pyta Mollie o identyfikator płatności zapisany w transakcji, nigdy o podany w zapytaniu, a `paid` liczy się tylko wtedy, gdy Mollie podaje tę samą kwotę i walutę co transakcja. Inaczej kupujący mógłby opłacić tanią płatność i przedstawić ją jako dowód dla drogiej transakcji. Rozbieżność jest odrzucana i zapisywana w logu, a webhook dostaje potwierdzenie (ponowne pytanie przeczytałoby to samo).
- **Nikt nie potwierdzi transakcji, której nie udowodni jako swojej.** `confirm-order` wymaga zalogowanego właściciela transakcji albo `secret` koszyka. Identyfikator, który nie pasuje do niczego, dostaje tę samą odpowiedź co należący do kogoś innego (z `confirm-order` ogólne HTTP 500 `Error confirming order.` wtyczki, które wtyczka daje na każdą odmowę adaptera; z endpointu statusu HTTP 403), więc żadnego z nich nie da się użyć do sprawdzania, które transakcje istnieją.
- **Za te same produkty w koszyku płaci się raz.** Kupujący, który zapłacił i nie wrócił do sklepu, dalej ma opłacone produkty w koszyku, a rozpoczęcie kolejnej płatności za nie jest odrzucane. Wtyczka po każdym zakupie używa dalej tego samego koszyka z ustawionym `purchasedAt`, więc samo pole nie rozstrzyga: za produkt dodany do koszyka po zakupie można zapłacić, za ten, który był w nim w chwili zapłaty, nie, także gdy później zwiększono jego ilość. Kupujący musi go usunąć i dodać jeszcze raz. Wywołuj `clearCart()` po odpowiedzi `confirm-order`, tak jak robi to szablon Payload, wtedy dotyczy to tylko kupujących, którzy nie wrócili do sklepu. Czas dodania pozycji czytany jest z identyfikatora wiersza, który nadaje Payload (ObjectId zawiera czas); jeśli sklep nadaje wierszom koszyka własne identyfikatory, po ustawieniu `purchasedAt` każda pozycja liczy się jako opłacona. Płatności rozpoczęte wcześniej nie są wycofywane: kupujący z dwiema otwartymi stronami płatności może opłacić obie. Każda dostaje wtedy własne zamówienie i zdejmuje stan, bo pobrane pieniądze nigdy nie zostają bez zamówienia, a zwrot nadwyżki należy do Ciebie.
- **Klucz zostaje na serwerze.** Błędy z API Mollie są sprowadzane do komunikatu Mollie i statusu HTTP, zanim trafią do logu albo odpowiedzi; nie ma w nich klucza ani adresu API.

## Kwoty

Payload trzyma pieniądze w jednostkach podrzędnych (całkowite grosze), Mollie przyjmuje i zwraca tekst dziesiętny z dokładnie dwoma miejscami (`"19.99"`). W obie strony to wyłącznie przestawianie znaków, bez dzielenia i mnożenia, więc nie ma miejsca na dryf zaokrągleń.

**Tylko waluty z dwoma miejscami po przecinku.** Waluta, której jednostka podrzędna nie jest setną częścią (JPY nie ma żadnej, KWD ma trzy), jest odrzucana przy starcie płatności z komunikatem, by usunąć ją z `supportedCurrencies` wtyczki, zamiast pobrać kwotę błędną o rząd wielkości. Pakiet eksportuje definicje walut `PLN` i `EUR`.

## Znane ograniczenia

- **Stan magazynu może zejść poniżej zera.** Rozliczenie zdejmuje stan tak jak wtyczka, zwykłym zmniejszeniem: nic nie odrzuca płatności dlatego, że półka opustoszała między koszykiem a płatnością.
- **Webhook czeka na drugą ścieżkę, a to czekanie ma limit.** Gdy `confirm-order` kupującego zajął transakcję, webhook czeka do `settlementWaitTimeoutMs` (5 sekund) na jego zamówienie, potem odpowiada błędem i Mollie wywołuje go później ponownie. Sklep, którego rozliczenie zwykle trwa dłużej, powinien podnieść ten limit, trzymając sumę poniżej 15 sekund Mollie.
- **Zwrot zmienia transakcję, nie zamówienie.** Płatność zwrócona albo obciążona zwrotnie w całości ustawia transakcję na `refunded` i zostawia zamówienie bez zmian. Zwrot czeka najpierw w Mollie jako `pending`, a transakcja zmienia się, gdy Mollie zgłosi pieniądze jako zwrócone. Zwroty częściowe niczego nie zmieniają. Same zwroty robi się w panelu Mollie; ten pakiet ich nie tworzy.
- **Zajęcie transakcji omija hooki kolekcji**, dokładnie jak zajęcie wykonywane przez samą wtyczkę: hooki na `transactions` widzą końcową zmianę na `succeeded`, nie przejście na `processing`.
- **Zamówienie powstaje z transakcji, nie z koszyka.** Pozycje, kwota, waluta i adres dostawy pochodzą z migawki z chwili startu płatności.
- **Nie zaimplementowano:** listy pozycji zamówienia, a z nią Klarny, Billie, Riverty, Billink i voucherów (patrz [Metody płatności](#metody-płatności)), Orders API, ręcznego przechwycenia (płatność `authorized` zostaje `pending`), płatności cyklicznych i mandatów, Mollie Connect i tokenów dostępu organizacji, podpisanych webhooków „next generation” ani zwrotów przez API.

## Development

```bash
npm install
npm test     # buduje, potem uruchamia testy
```

Testy działają offline na atrapie API Mollie w pamięci, atrapie Payload i prawdziwym handlerze `confirm-order` wtyczki: konto Mollie nie jest potrzebne. [`dev/`](../dev/README.md) zawiera prawdziwą instancję Payload z wtyczką i tym adapterem oraz skrypt, który przeprowadził płatności na testowej stronie Mollie do pomiarów opisanych wyżej.

## Autor: Wellmade

Zbudowane i utrzymywane przez [Wellmade](https://wellmade.online/en), studio budujące sklepy na Payload i headless commerce. Siostrzany pakiet obsługuje Tpay: [`@wellmade-online/payload-ecommerce-tpay`](https://www.npmjs.com/package/@wellmade-online/payload-ecommerce-tpay).

Braki są wymienione w sekcji Znane ograniczenia; zgłoszenia i pull requesty są mile widziane, płatna praca nad pakietem jest możliwa.

## Licencja

MIT, zobacz [LICENSE](../LICENSE). Copyright (c) 2026 Wellmade.
