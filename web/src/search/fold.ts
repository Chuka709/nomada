/** «2885хот», «2885-ХОТ» хоёулаа «2885 ХОТ»-ыг олно. */
export const fold = (s: string): string => s.toLowerCase().replace(/[\s\-_.№#]+/g, '');
