package org.traccar;

/** Nomada shim: decoder-уудын ашигладаг фреймийн хязгаарын тогтмолууд л үлдсэн. */
public final class BaseProtocol {

  public static final int MAX_FRAME_LENGTH = 1024;
  public static final int MAX_FRAME_LENGTH_LARGE = 32 * 1024;

  private BaseProtocol() {}
}
