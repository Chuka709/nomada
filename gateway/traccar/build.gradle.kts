// Traccar-ийн decoder-ууд (src/upstream — sync.sh, гараар засахгүй) + серверийн ангиудын
// орлуулагч (src/shim). Upstream кодыг манай Error Prone/NullAway/-Werror-оор шалгахгүй.
plugins {
    `java-library`
}

java {
    toolchain { languageVersion = JavaLanguageVersion.of(21) }
}

repositories { mavenCentral() }

sourceSets {
    main {
        java.setSrcDirs(listOf("src/upstream/java", "src/shim/java"))
    }
}

dependencies {
    api(platform(libs.netty.bom))
    api(libs.netty.handler)
    implementation(libs.slf4j.api)
    implementation(libs.commons.codec)
    // model-ийн Jackson annotation-ууд gateway-ийн compile-д харагдах ёстой (-Werror).
    api(libs.jackson.databind)
    implementation(libs.jakarta.inject)
}

tasks.withType<JavaCompile>().configureEach {
    options.encoding = "UTF-8"
    options.release = 21
    options.isWarnings = false
}

tasks.withType<Jar>().configureEach {
    metaInf { from("LICENSE.txt", "NOTICE") }
}
