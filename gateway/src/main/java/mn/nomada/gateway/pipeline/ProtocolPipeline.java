package mn.nomada.gateway.pipeline;

import io.netty.channel.ChannelHandler;
import io.netty.channel.ChannelPipeline;
import mn.nomada.gateway.Stats;
import mn.nomada.gateway.kafka.RecordSink;
import mn.nomada.gateway.protocol.ProtocolSpec;
import mn.nomada.gateway.registry.DeviceRegistry;
import org.traccar.BaseProtocolDecoder;
import org.traccar.config.Config;
import org.traccar.database.CommandsManager;
import org.traccar.database.MediaManager;
import org.traccar.database.StatisticsManager;
import org.traccar.session.ConnectionManager;
import org.traccar.session.cache.CacheManager;

/**
 * Холболтын протоколын хэсэг: frame decoder → {@link FrameGate} → Traccar decoder → collector.
 * Traccar-ийн manager-уудыг (shim) энд нэг удаа үүсгэж, холболт бүрийн decoder-т өгнө.
 */
public final class ProtocolPipeline {

  private final DeviceRegistry registry;
  private final RecordSink sink;
  private final Messages messages;
  private final Stats stats;

  private final Config config = new Config();
  private final CacheManager cacheManager = new CacheManager(config);
  private final StatisticsManager statisticsManager = new StatisticsManager();
  private final MediaManager mediaManager = new MediaManager();
  private final CommandsManager commandsManager = new CommandsManager();
  private final ConnectionManager connectionManager;

  public ProtocolPipeline(
      DeviceRegistry registry, RecordSink sink, Messages messages, Stats stats) {
    this.registry = registry;
    this.sink = sink;
    this.messages = messages;
    this.stats = stats;
    this.connectionManager = new ConnectionManager(new DeviceResolver(registry));
  }

  public void addTo(ChannelPipeline pipeline, ProtocolSpec spec) {
    BaseProtocolDecoder decoder = spec.newProtocolDecoder();
    decoder.setConfig(config);
    decoder.setCacheManager(cacheManager);
    decoder.setConnectionManager(connectionManager);
    decoder.setStatisticsManager(statisticsManager);
    decoder.setMediaManager(mediaManager);
    decoder.setCommandsManager(commandsManager);
    FrameGate gate = new FrameGate(spec, registry, sink, messages, stats);
    pipeline.addLast("frame", spec.newFrameDecoder());
    ChannelHandler encoder = spec.newEncoder();
    if (encoder != null) {
      pipeline.addLast("encoder", encoder); // gate-ийн бичсэн хариуг (String г.м.) байт болгоно
    }
    pipeline.addLast("gate", gate).addLast("decoder", decoder).addLast("collect", gate.collector());
  }
}
