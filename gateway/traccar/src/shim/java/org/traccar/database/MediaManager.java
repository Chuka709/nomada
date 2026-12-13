package org.traccar.database;

import io.netty.buffer.ByteBuf;

/**
 * Nomada shim: зураг/медиаг gateway хадгалдаггүй (түүхий пакет {@code raw.packets}-д бүтнээрээ
 * очно). {@code null} буцаахад Traccar {@code image} атрибутыг тавихгүй.
 */
public class MediaManager {

  public String writeFile(String uniqueId, ByteBuf buf, String extension) {
    return null;
  }
}
