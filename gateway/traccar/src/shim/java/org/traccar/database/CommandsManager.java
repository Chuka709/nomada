package org.traccar.database;

import java.util.Collection;
import java.util.List;
import org.traccar.model.Command;

/** Nomada shim: командын дараалал M08-ийн дараагийн шатанд; одоохондоо үргэлж хоосон. */
public class CommandsManager {

  public Collection<Command> readQueuedCommands(long deviceId) {
    return List.of();
  }
}
