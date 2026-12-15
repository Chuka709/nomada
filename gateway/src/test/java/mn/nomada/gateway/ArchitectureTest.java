package mn.nomada.gateway;

import static com.tngtech.archunit.lang.syntax.ArchRuleDefinition.noClasses;
import static com.tngtech.archunit.library.dependencies.SlicesRuleDefinition.slices;

import com.tngtech.archunit.core.domain.JavaClasses;
import com.tngtech.archunit.core.importer.ClassFileImporter;
import com.tngtech.archunit.core.importer.ImportOption;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

/**
 * Давхаргын дүрэм (docs/14 «Java»: ArchUnit). Decoder нь Kafka, сан, сүлжээг дуудахгүй; Netty event
 * loop дээр ажилладаг pipeline, protocol-д blocking дуудлага байхгүй. Traccar-аас хуулсан модуль
 * ({@code traccar/}) энд хамаарахгүй — зөвхөн манай код.
 */
class ArchitectureTest {

  private static final String[] EVENT_LOOP = {
    "mn.nomada.gateway.pipeline..", "mn.nomada.gateway.protocol.."
  };

  private static JavaClasses classes;

  @BeforeAll
  static void load() {
    classes =
        new ClassFileImporter()
            .withImportOption(ImportOption.Predefined.DO_NOT_INCLUDE_TESTS)
            .importPackages("mn.nomada.gateway");
  }

  @Test
  void decodersDoNotTouchKafkaDatabaseNetworkOrOtherLayers() {
    noClasses()
        .that()
        .resideInAPackage("mn.nomada.gateway.protocol..")
        .should()
        .dependOnClassesThat()
        .resideInAnyPackage(
            "org.apache.kafka..",
            "java.sql..",
            "java.net.http..",
            "mn.nomada.gateway.kafka..",
            "mn.nomada.gateway.registry..",
            "mn.nomada.gateway.server..",
            "mn.nomada.gateway.pipeline..")
        .because("decoder нь bytes → бичлэг цэвэр функц (docs/14 «Netty-ийн дүрэм»)")
        .check(classes);
  }

  @Test
  void eventLoopCodeDoesNotBlock() {
    noClasses()
        .that()
        .resideInAnyPackage(EVENT_LOOP)
        .should()
        .callMethod(Thread.class, "sleep", long.class)
        .orShould()
        .callMethod(Future.class, "get")
        .orShould()
        .callMethod(Future.class, "get", long.class, TimeUnit.class)
        .orShould()
        .callMethod(CompletableFuture.class, "get")
        .orShould()
        .callMethod(CompletableFuture.class, "get", long.class, TimeUnit.class)
        .orShould()
        .callMethod(CompletableFuture.class, "join")
        .because("Netty event loop дээр blocking хориотой (docs/14)")
        .check(classes);
  }

  @Test
  void eventLoopCodeDoesNotUseBlockingClients() {
    noClasses()
        .that()
        .resideInAnyPackage(EVENT_LOOP)
        .should()
        .dependOnClassesThat()
        .resideInAnyPackage("java.sql..", "java.net.http..")
        .because("Netty event loop дээр blocking I/O хориотой (docs/14)")
        .check(classes);
  }

  @Test
  void noPackageCycles() {
    slices().matching("mn.nomada.gateway.(*)..").should().beFreeOfCycles().check(classes);
  }
}
