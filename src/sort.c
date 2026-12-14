
#include <string.h>
#include <stdlib.h>
#include "config.h"
#include "uart.h"
#include "memory.h"
#include "sort.h"

/*
   heap sort algorithm for data located outside RAM
   addr:     start address of pointer table
   i:        index (in 32-bit elements)
   heapsize: size of heap (in 32-bit elements)
*/

uint32_t stat_getstring = 0;
static char sort_str1[SORT_STRLEN+1], sort_str2[SORT_STRLEN+1];
uint32_t ptrcache[QSORT_MAXELEM] IN_AHBRAM;

/* get element from pointer table in external RAM*/
uint32_t sort_get_elem(uint32_t base, unsigned int index) {
  return sram_readlong(base+4*index);
}

/* put element from pointer table in external RAM */
void sort_put_elem(uint32_t base, unsigned int index, uint32_t elem) {
  sram_writelong(elem, base+4*index);
}

/* compare strings pointed to by elements of pointer table */
int sort_cmp_idx(uint32_t base, unsigned int index1, unsigned int index2) {
  uint32_t elem1, elem2;
  elem1 = sort_get_elem(base, index1);
  elem2 = sort_get_elem(base, index2);
  return sort_cmp_elem((void*)&elem1, (void*)&elem2);
}

/* read the name of a directory entry into buf, a directory's without its
   trailing slash (names are only compared between two directories or two
   files, so the slash never takes part) */
static void sort_load_name(char *buf, uint32_t el) {
  sort_getstring_for_dirent(buf, el);
  if (el & 0x40000000) {
    char *slash = strrchr(buf, '/');
    if(slash != NULL) *slash = 0;
  }
}

/* compare el1, whose name sort_load_name() has put into sort_str1, with el2;
   el2's name is read only when the entry types don't decide */
static int sort_cmp_loaded(uint32_t el1, uint32_t el2) {
  /* parent dir is always the first entry */
  if (el1 & 0x80000000) return -1;
  if (el2 & 0x80000000) return 1;

  if ((el1 & 0x40000000) && !(el2 & 0x40000000)) {
    return -1;
  }

  if (!(el1 & 0x40000000) && (el2 & 0x40000000)) {
    return 1;
  }

  sort_load_name(sort_str2, el2);
  if (*sort_str1 == '.') return -1;
  if (*sort_str2 == '.') return 1;

  return strcasecmp(sort_str1, sort_str2);
}

int sort_cmp_elem(const void* elem1, const void* elem2) {
  uint32_t el1 = *(uint32_t*)elem1;
  sort_load_name(sort_str1, el1);
  return sort_cmp_loaded(el1, *(uint32_t*)elem2);
}

/* get truncated string from database */
void sort_getstring_for_dirent(char *ptr, uint32_t addr) {
  sram_readstrn(ptr, addr + SRAM_MENU_ADDR + 6, SORT_STRLEN);
}

/* get truncated string from database */
void sort_getstring_for_dirent_old(char *ptr, uint32_t addr) {
  uint8_t leaf_offset;
  if(addr & 0xc0000000) {
    /* is directory link, name offset 4 */
    leaf_offset = sram_readbyte(addr + 4 + SRAM_MENU_ADDR);
    sram_readstrn(ptr, addr + 5 + leaf_offset + SRAM_MENU_ADDR, SORT_STRLEN);
  } else {
    /* is file link, name offset 6 */
    leaf_offset = sram_readbyte(addr + 6 + SRAM_MENU_ADDR);
    sram_readstrn(ptr, addr + 7 + leaf_offset + SRAM_MENU_ADDR, SORT_STRLEN);
  }
}

void sort_heapify(uint32_t addr, unsigned int i, unsigned int heapsize)
{
  while(1) {
    unsigned int l = 2*i+1;
    unsigned int r = 2*i+2;
    unsigned int largest = (l < heapsize && sort_cmp_idx(addr, i, l) < 0) ? l : i;

    if(r < heapsize && sort_cmp_idx(addr, largest, r) < 0)
      largest = r;

    if(largest != i) {
      uint32_t tmp = sort_get_elem(addr, i);
      sort_put_elem(addr, i, sort_get_elem(addr, largest));
      sort_put_elem(addr, largest, tmp);
      i = largest;
    }
    else break;
  }
}

/* Binary insertion sort of the pointer table in ptrcache. Each comparison
   reads a name from cart memory, so the count of comparisons is what takes
   time: at most about n*log2(n), fewer than qsort needs, and n-1 for a
   directory that is already in order. The name of the entry being inserted
   is read once per insertion, not at each comparison. The moves stay in RAM. */
static void sort_ptrcache(unsigned int size) {
  for(unsigned int i = 1; i < size; i++) {
    uint32_t elem = ptrcache[i];
    sort_load_name(sort_str1, elem);
    if(sort_cmp_loaded(elem, ptrcache[i - 1]) >= 0) continue;
    /* elem goes somewhere in 0..i-1 */
    unsigned int lo = 0, hi = i - 1;
    while(lo < hi) {
      unsigned int mid = (lo + hi) / 2;
      if(sort_cmp_loaded(elem, ptrcache[mid]) < 0) hi = mid;
      else lo = mid + 1;
    }
    memmove(&ptrcache[lo + 1], &ptrcache[lo], (i - lo) * sizeof(ptrcache[0]));
    ptrcache[lo] = elem;
  }
}

void sort_dir(uint32_t addr, unsigned int size)
{
stat_getstring=0;
  if(size > QSORT_MAXELEM) {
    printf("more than %d dir entries, doing slower in-place sort\n", QSORT_MAXELEM);
    ext_heapsort(addr, size);
  } else {
    /* retrieve, sort, and store dir table */
    sram_readblock(ptrcache, addr, size*4);
    sort_ptrcache(size);
    sram_writeblock(ptrcache, addr, size*4);
  }
}

void ext_heapsort(uint32_t addr, unsigned int size) {
  for(unsigned int i = size/2; i > 0;) sort_heapify(addr, --i, size);

  for(unsigned int i = size-1; i>0; --i) {
    uint32_t tmp = sort_get_elem(addr, 0);
    sort_put_elem(addr, 0, sort_get_elem(addr, i));
    sort_put_elem(addr, i, tmp);
    sort_heapify(addr, 0, i);
  }
}

