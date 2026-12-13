/* strtol.c: strtol, strtoul and atoi in place of newlib's

   newlib's versions go through its locale code; these handle the C locale
   only, which is all the firmware parses, and take a fraction of the space.
   They give the same results as newlib's: leading white space, a sign,
   "0x" for base 0 and 16, a leading 0 for octal with base 0, ERANGE on
   overflow, and *end after the last digit, or at the start if there is no
   number (also for a "0x" without hex digits, where glibc takes the "0").
*/

#include <errno.h>
#include <limits.h>
#include <stdlib.h>

static unsigned long parse(const char *s, char **end, int base, int *neg, int *ovf) {
  const char *p = s;
  unsigned long val = 0;
  int digits = 0;

  *neg = *ovf = 0;
  while(*p == ' ' || (*p >= '\t' && *p <= '\r')) p++;
  if(*p == '-' || *p == '+') {
    *neg = (*p == '-');
    p++;
  }
  if((base == 0 || base == 16) && p[0] == '0' && (p[1] | 0x20) == 'x') {
    p += 2;
    base = 16;
  } else if(base == 0) {
    base = (*p == '0') ? 8 : 10;
  }
  for(;; p++) {
    unsigned int digit = (unsigned char)*p - '0';
    if(digit > 9) {
      digit = ((unsigned char)*p | 0x20) - 'a';
      digit = (digit < 26) ? digit + 10 : 36;
    }
    if(digit >= (unsigned int)base) break;
    if(val > (ULONG_MAX - digit) / base) *ovf = 1;
    val = val * base + digit;
    digits = 1;
  }
  if(end) {
    *end = (char *)(digits ? p : s);
  }
  return val;
}

unsigned long strtoul(const char *s, char **end, int base) {
  int neg, ovf;
  unsigned long val = parse(s, end, base, &neg, &ovf);
  if(ovf) {
    errno = ERANGE;
    return ULONG_MAX;
  }
  return neg ? -val : val;
}

long strtol(const char *s, char **end, int base) {
  int neg, ovf;
  unsigned long val = parse(s, end, base, &neg, &ovf);
  if(ovf || val > (unsigned long)LONG_MAX + neg) {
    errno = ERANGE;
    return neg ? LONG_MIN : LONG_MAX;
  }
  if(!neg) return (long)val;
  return (val == (unsigned long)LONG_MAX + 1) ? LONG_MIN : -(long)val;
}

int atoi(const char *s) {
  return (int)strtol(s, NULL, 10);
}
