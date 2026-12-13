# marie-bench-synthetic 0.1.0: ollama-vision:gemma4:12b prompt3-schema2-post2

Data set privacy: synthetic. Labels: labels verified, scoring original labels, 20 of 20 documents verified (100.0 %). Extractor location: local. Split: all. Date: 2026-12-13T22:25:26.863Z.

## Overall

- documents: 20
- weighted field accuracy: 93.8 %
- document accuracy: 100.0 %
- tax breakdown accuracy: 100.0 %
- ANLS supplier name: 100.0 %
- ANLS supplier address: 99.5 %
- calibration error (ECE): 0.102 (300 fields with confidence)
- automation, fields: 89.4 % (threshold 0.30, precision 99.7 %, target 99.5 %)
- automation, documents: 100.0 % (threshold 0.30, precision 100.0 %, target 99.5 %)
- seconds per document: median 6.4, p90 11.6

## Per field

| field | accuracy | correct | accuracy if present | present | unlabelled |
|---|---|---|---|---|---|
| supplierName | 100.0 % | 20/20 | 100.0 % | 20/20 | 0 |
| supplierVatId | 95.0 % | 19/20 | 94.7 % | 18/19 | 0 |
| supplierAddress | 85.0 % | 17/20 | 85.0 % | 17/20 | 0 |
| documentNumber | 100.0 % | 20/20 | 100.0 % | 20/20 | 0 |
| issueDate | 100.0 % | 20/20 | 100.0 % | 20/20 | 0 |
| serviceDate | 55.0 % | 11/20 | 100.0 % | 9/9 | 0 |
| dueDate | 100.0 % | 20/20 | 100.0 % | 15/15 | 0 |
| currency | 100.0 % | 20/20 | 100.0 % | 20/20 | 0 |
| net | 95.0 % | 19/20 | 95.0 % | 19/20 | 0 |
| tax | 100.0 % | 20/20 | 100.0 % | 20/20 | 0 |
| gross | 100.0 % | 20/20 | 100.0 % | 20/20 | 0 |
| taxBreakdown | 100.0 % | 20/20 | 100.0 % | 20/20 | 0 |
| iban | 100.0 % | 20/20 | 100.0 % | 15/15 | 0 |
| paymentReference | 100.0 % | 20/20 | 100.0 % | 11/11 | 0 |
| documentKind | 100.0 % | 20/20 | 100.0 % | 20/20 | 0 |
| lines | 0.0 % | 0/20 | 0.0 % | 0/20 | 0 |

## Per tag

| tag | docs | weighted | doc acc. | tax breakdown |
|---|---|---|---|---|
| credit_note | 2 | 96.6 % | 100.0 % | 100.0 % |
| digital_pdf | 20 | 93.8 % | 100.0 % | 100.0 % |
| foreign_currency | 1 | 96.6 % | 100.0 % | 100.0 % |
| foreign_supplier | 6 | 96.6 % | 100.0 % | 100.0 % |
| multi_page | 2 | 93.1 % | 100.0 % | 100.0 % |
| reverse_charge | 4 | 96.6 % | 100.0 % | 100.0 % |
| till_receipt | 3 | 88.5 % | 100.0 % | 100.0 % |
| two_rates | 8 | 92.7 % | 100.0 % | 100.0 % |

## Per split

| split | docs | weighted | doc acc. | tax breakdown |
|---|---|---|---|---|
| dev | 14 | 93.1 % | 100.0 % | 100.0 % |
| heldout | 6 | 95.4 % | 100.0 % | 100.0 % |

## Confidence reasons vs. correctness

Per reason code (a field can carry several): labelled fields with the code, and how many of them were correct.

| reason | fields | correct | share correct |
|---|---|---|---|
| grounded | 244 | 235 | 96.3 % |
| role_confirmed | 161 | 161 | 100.0 % |
| arithmetic_ok | 76 | 76 | 100.0 % |
| format_ok | 64 | 64 | 100.0 % |
| value_absent | 22 | 22 | 100.0 % |
| absent_no_hint | 21 | 21 | 100.0 % |
| kind_keyword | 20 | 20 | 100.0 % |
| role_unknown | 20 | 20 | 100.0 % |
| not_grounded | 14 | 9 | 64.3 % |
| role_conflict | 9 | 0 | 0.0 % |
| shared_occurrence | 9 | 0 | 0.0 % |
| arithmetic_failed | 4 | 3 | 75.0 % |
| absent_hinted | 1 | 1 | 100.0 % |
| format_invalid | 1 | 0 | 0.0 % |

## Extractor details

```json
{
  "model": "gemma4:12b",
  "modelTag": "gemma4:12b",
  "modelDigest": "c7597fc90b86aff6965317f37dd5465402284e26382d9b4bf2dfe3ef1491f4b6",
  "ollamaVersion": "0.40.22",
  "baseUrl": "http://127.0.0.1:11434",
  "network": "loopback",
  "promptVersion": "3",
  "schemaVersion": "2",
  "postprocessVersion": "2",
  "options": {
    "temperature": 0,
    "seed": 42,
    "num_ctx": 16384,
    "num_predict": 2048,
    "think": false,
    "keep_alive": "10m"
  },
  "render": {
    "maxPages": 3,
    "maxLongSide": 1600
  },
  "timeoutMs": 180000
}
```

## Failures

- plain-1
  - lines: missing; expected [{"description":"Montage vor Ort","amount":51507,"rateBp":2000,"basis":"net"},{"description":"Ordner breit","amount":70830,"rateBp":2000,"basis":"net"},{"description":"Etikettenrolle","amount":1031,"rateBp":2000,"basis":"net"}], got null
- plain-2
  - lines: missing; expected [{"description":"Anfahrtspauschale","amount":82420,"rateBp":2000,"basis":"net"},{"description":"Kabelbinder 100 Stk","amount":44442,"rateBp":2000,"basis":"net"}], got null
- plain-3
  - supplierAddress: wrong; expected "Phantasiering 48, 8333 Nimmerdorf", got "Phantasierung 48 8333 Nimmerdorf"
  - serviceDate: wrong; expected null, got {"from":"2026-05-30","to":"2026-05-30"}
  - lines: missing; expected [{"description":"Beratung, pro Stunde","amount":81891,"rateBp":1300,"basis":"net"},{"description":"Etikettenrolle","amount":60112,"rateBp":1300,"basis":"net"}], got null
- plain-4
  - supplierVatId: wrong; expected "ATU76766625", got "ATU7676625"
  - lines: missing; expected [{"description":"Wartungsvertrag, Quartal","amount":131238,"rateBp":1300,"basis":"net"},{"description":"Druckerpapier A4, 500 Blatt","amount":17061,"rateBp":1300,"basis":"net"},{"description":"Beratung, pro Stunde","amount":52010,"rateBp":1300,"basis":"net"},{"description":"Kabelbinder 100 Stk","amount":31234,"rateBp":1300,"basis":"net"}], got null
- two-rates-1
  - serviceDate: wrong; expected null, got {"from":"2026-09-19","to":"2026-09-19"}
  - lines: missing; expected [{"description":"Druckerpapier A4, 500 Blatt","amount":4151,"rateBp":2000,"basis":"net"},{"description":"Druckerpapier A4, 500 Blatt","amount":35628,"rateBp":1000,"basis":"net"},{"description":"Anfahrtspauschale","amount":72930,"rateBp":1000,"basis":"net"},{"description":"Schulung, Halbtag","amount":4930,"rateBp":1000,"basis":"net"},{"description":"Beratung, pro Stunde","amount":11950,"rateBp":2000,"basis":"net"},{"description":"Toner schwarz","amount":16109,"rateBp":1000,"basis":"net"},{"description":"Ordner breit","amount":43482,"rateBp":2000,"basis":"net"}], got null
- two-rates-2
  - serviceDate: wrong; expected null, got {"from":"2026-06-12","to":"2026-06-12"}
  - lines: missing; expected [{"description":"Wartungsvertrag, Quartal","amount":10863,"rateBp":2000,"basis":"net"},{"description":"Beratung, pro Stunde","amount":24525,"rateBp":1000,"basis":"net"},{"description":"Beratung, pro Stunde","amount":69867,"rateBp":1000,"basis":"net"}], got null
- two-rates-3
  - serviceDate: wrong; expected null, got {"from":"2026-11-09","to":"2026-11-09"}
  - lines: missing; expected [{"description":"Etikettenrolle","amount":22500,"rateBp":2000,"basis":"net"},{"description":"Anfahrtspauschale","amount":6908,"rateBp":1000,"basis":"net"},{"description":"Notizblock kariert","amount":11168,"rateBp":2000,"basis":"net"},{"description":"Wartungsvertrag, Quartal","amount":6632,"rateBp":2000,"basis":"net"}], got null
- subscription-1
  - lines: missing; expected [{"description":"Team plan, 10 seat(s)","amount":12000,"rateBp":0,"basis":"net"}], got null
- subscription-2
  - lines: missing; expected [{"description":"Team plan, 6 seat(s)","amount":7200,"rateBp":0,"basis":"net"}], got null
- subscription-3
  - lines: missing; expected [{"description":"Team plan, 3 seat(s)","amount":7200,"rateBp":0,"basis":"net"}], got null
- subscription-usd-1
  - lines: missing; expected [{"description":"Team plan, 1 seat(s)","amount":1200,"rateBp":0,"basis":"net"}], got null
- till-1
  - supplierAddress: wrong; expected "Phantasiering 3, 8848 Musterhausen", got "Phantasierung 3 8848 Musterhausen"
  - serviceDate: wrong; expected null, got {"from":"2026-07-21","to":"2026-07-21"}
  - lines: missing; expected [{"description":"Kaffee gemahlen","amount":113,"rateBp":1000,"basis":"gross"},{"description":"Semmel","amount":1540,"rateBp":1000,"basis":"gross"},{"description":"Milch 1 L","amount":1734,"rateBp":1000,"basis":"gross"},{"description":"Apfel lose","amount":739,"rateBp":1000,"basis":"gross"},{"description":"Apfel lose","amount":178,"rateBp":1000,"basis":"gross"}], got null
- till-2
  - serviceDate: wrong; expected null, got {"from":"2026-04-29","to":"2026-04-29"}
  - net: wrong; expected 2212, got 2178
  - lines: missing; expected [{"description":"Milch 1 L","amount":234,"rateBp":1000,"basis":"gross"},{"description":"Notizblock","amount":737,"rateBp":2000,"basis":"gross"},{"description":"Semmel","amount":1016,"rateBp":1000,"basis":"gross"},{"description":"Apfel lose","amount":508,"rateBp":1000,"basis":"gross"}], got null
- till-3
  - supplierAddress: wrong; expected "Phantasiering 80, 9261 Probenau", got "Phantasierung 80 9261 Probenau"
  - serviceDate: wrong; expected null, got {"from":"2026-05-06","to":"2026-05-06"}
  - lines: missing; expected [{"description":"Apfel lose","amount":1016,"rateBp":1000,"basis":"gross"},{"description":"Brot","amount":550,"rateBp":1000,"basis":"gross"},{"description":"Semmel","amount":348,"rateBp":1000,"basis":"gross"},{"description":"Notizblock","amount":1047,"rateBp":2000,"basis":"gross"}], got null
- long-1
  - serviceDate: wrong; expected null, got {"from":"2026-01-01","to":"2026-01-01"}
  - lines: missing; expected [{"description":"Schulung, Halbtag 01","amount":33056,"rateBp":2000,"basis":"net"},{"description":"Druckerpapier A4, 500 Blatt 02","amount":63800,"rateBp":2000,"basis":"net"},{"description":"Beratung, pro Stunde 03","amount":17822,"rateBp":2000,"basis":"net"},{"description":"Toner schwarz 04","amount":123270,"rateBp":2000,"basis":"net"},{"description":"Schulung, Halbtag 05","amount":8361,"rateBp":2000,"basis":"net"},{"description":"Wartungsvertrag, Quartal 06","amount":141112,"rateBp":2000,"basis":"net"},{"description":"Beratung, pro Stunde 07","amount":15358,"rateBp":2000,"basis":"net"},{"description":"Montage vor Ort 08","amount":24324,"rateBp":2000,"basis":"net"},{"description":"Montage vor Ort 09","amount":43407,"rateBp":2000,"basis":"net"},{"description":"Wartungsvertrag, Quartal 10","amount":35704,"rateBp":2000,"basis":"net"},{"description":"Anfahrtspauschale 11","amount":3806,"rateBp":2000,"basis":"net"},{"description":"Wartungsvertrag, Quartal 12","amount":5066,"rateBp":2000,"basis":"net"},{"description":"Beratung, pro Stunde 13","amount":54536,"rateBp":2000,"basis":"net"},{"description":"Toner schwarz 14","amount":89502,"rateBp":2000,"basis":"net"},{"description":"Verpackungsmaterial 15","amount":1600,"rateBp":2000,"basis":"net"},{"description":"Notizblock kariert 16","amount":72072,"rateBp":2000,"basis":"net"},{"description":"Anfahrtspauschale 17","amount":46470,"rateBp":2000,"basis":"net"},{"description":"Schulung, Halbtag 18","amount":71004,"rateBp":2000,"basis":"net"},{"description":"Montage vor Ort 19","amount":115616,"rateBp":2000,"basis":"net"},{"description":"Etikettenrolle 20","amount":30981,"rateBp":2000,"basis":"net"},{"description":"Notizblock kariert 21","amount":74538,"rateBp":2000,"basis":"net"},{"description":"Toner schwarz 22","amount":108261,"rateBp":2000,"basis":"net"},{"description":"Verpackungsmaterial 23","amount":13575,"rateBp":2000,"basis":"net"},{"description":"Anfahrtspauschale 24","amount":70200,"rateBp":2000,"basis":"net"},{"description":"Druckerpapier A4, 500 Blatt 25","amount":8052,"rateBp":2000,"basis":"net"},{"description":"Ordner breit 26","amount":7707,"rateBp":2000,"basis":"net"},{"description":"Verpackungsmaterial 27","amount":7725,"rateBp":2000,"basis":"net"},{"description":"Schulung, Halbtag 28","amount":13336,"rateBp":2000,"basis":"net"},{"description":"Schulung, Halbtag 29","amount":20644,"rateBp":2000,"basis":"net"},{"description":"Wartungsvertrag, Quartal 30","amount":24576,"rateBp":2000,"basis":"net"},{"description":"Beratung, pro Stunde 31","amount":29488,"rateBp":2000,"basis":"net"},{"description":"Kabelbinder 100 Stk 32","amount":94602,"rateBp":2000,"basis":"net"},{"description":"Notizblock kariert 33","amount":42018,"rateBp":2000,"basis":"net"},{"description":"Verpackungsmaterial 34","amount":64617,"rateBp":2000,"basis":"net"},{"description":"Etikettenrolle 35","amount":119770,"rateBp":2000,"basis":"net"},{"description":"Toner schwarz 36","amount":122325,"rateBp":2000,"basis":"net"}], got null
- long-2
  - serviceDate: wrong; expected null, got {"from":"2026-05-19","to":"2026-05-19"}
  - lines: missing; expected [{"description":"Ordner breit 01","amount":56835,"rateBp":2000,"basis":"net"},{"description":"Verpackungsmaterial 02","amount":46264,"rateBp":1000,"basis":"net"},{"description":"Kabelbinder 100 Stk 03","amount":31539,"rateBp":2000,"basis":"net"},{"description":"Schulung, Halbtag 04","amount":47946,"rateBp":2000,"basis":"net"},{"description":"Toner schwarz 05","amount":161847,"rateBp":2000,"basis":"net"},{"description":"Wartungsvertrag, Quartal 06","amount":1134,"rateBp":2000,"basis":"net"},{"description":"Wartungsvertrag, Quartal 07","amount":24902,"rateBp":2000,"basis":"net"},{"description":"Verpackungsmaterial 08","amount":8713,"rateBp":1000,"basis":"net"},{"description":"Druckerpapier A4, 500 Blatt 09","amount":2610,"rateBp":2000,"basis":"net"},{"description":"Kabelbinder 100 Stk 10","amount":3416,"rateBp":1000,"basis":"net"},{"description":"Anfahrtspauschale 11","amount":20900,"rateBp":1000,"basis":"net"},{"description":"Verpackungsmaterial 12","amount":80712,"rateBp":2000,"basis":"net"},{"description":"Wartungsvertrag, Quartal 13","amount":7781,"rateBp":2000,"basis":"net"},{"description":"Kabelbinder 100 Stk 14","amount":90232,"rateBp":2000,"basis":"net"},{"description":"Ordner breit 15","amount":61212,"rateBp":2000,"basis":"net"},{"description":"Druckerpapier A4, 500 Blatt 16","amount":14137,"rateBp":1000,"basis":"net"},{"description":"Verpackungsmaterial 17","amount":112491,"rateBp":2000,"basis":"net"},{"description":"Beratung, pro Stunde 18","amount":24129,"rateBp":2000,"basis":"net"},{"description":"Beratung, pro Stunde 19","amount":4227,"rateBp":1000,"basis":"net"},{"description":"Ordner breit 20","amount":9783,"rateBp":2000,"basis":"net"},{"description":"Anfahrtspauschale 21","amount":57687,"rateBp":1000,"basis":"net"},{"description":"Notizblock kariert 22","amount":35964,"rateBp":2000,"basis":"net"},{"description":"Verpackungsmaterial 23","amount":59192,"rateBp":2000,"basis":"net"},{"description":"Etikettenrolle 24","amount":49805,"rateBp":2000,"basis":"net"},{"description":"Notizblock kariert 25","amount":11263,"rateBp":2000,"basis":"net"},{"description":"Wartungsvertrag, Quartal 26","amount":4356,"rateBp":2000,"basis":"net"},{"description":"Ordner breit 27","amount":79240,"rateBp":2000,"basis":"net"},{"description":"Notizblock kariert 28","amount":46977,"rateBp":1000,"basis":"net"},{"description":"Ordner breit 29","amount":7112,"rateBp":1000,"basis":"net"},{"description":"Anfahrtspauschale 30","amount":21996,"rateBp":1000,"basis":"net"},{"description":"Ordner breit 31","amount":27939,"rateBp":1000,"basis":"net"},{"description":"Notizblock kariert 32","amount":119240,"rateBp":1000,"basis":"net"},{"description":"Notizblock kariert 33","amount":99510,"rateBp":1000,"basis":"net"},{"description":"Wartungsvertrag, Quartal 34","amount":94670,"rateBp":2000,"basis":"net"},{"description":"Kabelbinder 100 Stk 35","amount":125190,"rateBp":1000,"basis":"net"},{"description":"Beratung, pro Stunde 36","amount":52224,"rateBp":1000,"basis":"net"},{"description":"Kabelbinder 100 Stk 37","amount":50223,"rateBp":1000,"basis":"net"},{"description":"Montage vor Ort 38","amount":66948,"rateBp":1000,"basis":"net"}], got null
- credit-note-1
  - lines: missing; expected [{"description":"Schulung, Halbtag","amount":-4842,"rateBp":2000,"basis":"net"},{"description":"Anfahrtspauschale","amount":-40175,"rateBp":2000,"basis":"net"}], got null
- credit-note-2
  - lines: missing; expected [{"description":"Montage vor Ort","amount":-9120,"rateBp":2000,"basis":"net"},{"description":"Wartungsvertrag, Quartal","amount":-80118,"rateBp":1000,"basis":"net"}], got null
- de-invoice-1
  - lines: missing; expected [{"description":"Montage vor Ort","amount":36840,"rateBp":1900,"basis":"net"},{"description":"Verpackungsmaterial","amount":59718,"rateBp":1900,"basis":"net"},{"description":"Kabelbinder 100 Stk","amount":25320,"rateBp":1900,"basis":"net"},{"description":"Anfahrtspauschale","amount":35085,"rateBp":1900,"basis":"net"}], got null
- de-invoice-2
  - lines: missing; expected [{"description":"Ordner breit","amount":23442,"rateBp":1900,"basis":"net"},{"description":"Beratung, pro Stunde","amount":39942,"rateBp":700,"basis":"net"},{"description":"Wartungsvertrag, Quartal","amount":49776,"rateBp":1900,"basis":"net"},{"description":"Beratung, pro Stunde","amount":33792,"rateBp":1900,"basis":"net"},{"description":"Druckerpapier A4, 500 Blatt","amount":104994,"rateBp":1900,"basis":"net"}], got null
