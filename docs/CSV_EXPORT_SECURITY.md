# CSV export boundary

The CRM uses a single serializer for server exports and the finance, accounting, dashboard and report downloads. It wraps every field in quotes, doubles embedded quotes, and prefixes risky **text** with an apostrophe. Formula-leading ASCII and full-width characters, leading whitespace/format markers before a formula, and leading control characters are covered. Unicode normalization is used only for detection; the original visible name or label is not otherwise normalized. Finite values that are already typed as numbers, including negative financial amounts, remain numeric spreadsheet values.

The export format is UTF-8 with a BOM and CRLF, retaining the existing comma or semicolon delimiter. The stored CRM record, export authorization, filenames, and download scope are not modified. The browser download helper also releases its temporary URL after the download has started.

This reduces formula interpretation risk on the original CSV download; CSV cannot promise universal safety across every spreadsheet application or after a spreadsheet editor saves and reopens it. Import potentially untrusted fields as text and do not remove or bypass protective markers. For stronger cross-application typing guarantees, a future XLSX export should explicitly write untrusted cells as text. See [OWASP CSV Injection](https://community.owasp.org/attacks/CSV_Injection).

Regression evidence uses synthetic arithmetic-looking input and no real contacts, provider keys, or spreadsheets. The HTTP export test checks authenticated HTTP export, full-width markers, literal quoting, and retained attachment behavior. The shared serializer tests cover dangerous prefixes, delimiters, Unicode and typed negative numbers.
